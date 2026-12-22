import { randomUUID, createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, stat, rename, rm, readdir, utimes } from 'node:fs/promises'
import path from 'node:path'
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { z } from 'zod'
import type { AudioPreviewSnapshot } from '../../../shared/preview'
import { isAudioPreviewSource } from '../../../shared/audioFiles'
import { PreviewResourceService } from './PreviewResourceService'

const execFileAsync = promisify(execFile)
const probeSchema = z.object({
  streams: z.array(
    z.object({
      codec_type: z.string(),
      codec_name: z.string().optional()
    })
  ),
  format: z.object({ duration: z.string().optional() }).optional()
})
type AudioInfo = { codec: string; duration: number }
type ConversionJob = { status: 'converting' | 'ready' | 'failed'; progress: number; output: string }
type Entry = {
  snapshot: AudioPreviewSnapshot
  source: string
  identity: string
  info?: AudioInfo
  grants: string[]
  job?: ConversionJob
  output?: string
  remote: boolean
}
type Deps = {
  resources: PreviewResourceService
  cacheDirectory: string
  ffmpegPath: string
  ffprobePath: string
  fetch?: (input: string, init?: RequestInit) => Promise<Response>
}
const digest = (value: string): string => createHash('sha256').update(value).digest('hex')
const MIME: Record<string, string> = {
  '.mp3': 'audio/mpeg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.wav': 'audio/wav',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.weba': 'audio/webm'
}
const CODECS: Record<string, string[]> = {
  '.mp3': ['mp3'],
  '.m4a': ['aac'],
  '.aac': ['aac'],
  '.flac': ['flac'],
  '.wav': ['pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_u8', 'pcm_f32le'],
  '.ogg': ['vorbis', 'opus', 'flac'],
  '.oga': ['vorbis', 'opus', 'flac'],
  '.opus': ['opus', 'vorbis'],
  '.weba': ['opus', 'vorbis']
}
const CONVERTED_MIME = 'audio/mp4'

/** Audio has no annotation surface: it either plays as-is or converts once to AAC in M4A. */
export class AudioPreviewService {
  private readonly entries = new Map<string, Entry>()
  private readonly jobs = new Map<string, ConversionJob>()
  private readonly children = new Set<ChildProcess>()
  private readonly downloads = new Set<AbortController>()
  private queue = Promise.resolve()
  private disposed = false

  constructor(private readonly deps: Deps) {}

  async open(source: string): Promise<AudioPreviewSnapshot> {
    if (!isAudioPreviewSource(source)) throw new Error('Unsupported audio format')
    const remote = /^https:\/\//iu.test(source)
    if (!remote && !path.isAbsolute(source))
      throw new Error('Audio source must be an absolute path or HTTPS URL')
    const id = randomUUID()
    let identity: string
    let info: AudioInfo | undefined
    if (remote) {
      const response = await this.fetch(source, {
        method: 'HEAD',
        signal: AbortSignal.timeout(15000)
      }).catch(() => null)
      const validator =
        response?.ok && (response.headers.get('etag') || response.headers.get('last-modified'))
      identity = validator
        ? `${source}:${validator}:${response.headers.get('content-length')}`
        : `${source}:${id}`
    } else {
      const file = await stat(source)
      if (!file.isFile()) throw new Error('Audio source is unavailable')
      identity = `${source}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`
      info = await this.probe(source)
    }
    if (this.disposed) throw new Error('Audio preview closed')
    const extension = path.extname(remote ? new URL(source).pathname : source).toLowerCase()
    const mimeType = MIME[extension] || 'application/octet-stream'
    const grant = remote ? { url: source, id: '' } : this.deps.resources.grantFile(source, mimeType)
    const snapshot: AudioPreviewSnapshot = {
      id,
      url: grant.url,
      status: 'ready',
      mimeType,
      codec: info?.codec,
      duration: info?.duration,
      converted: false
    }
    const entry: Entry = {
      snapshot,
      source,
      identity,
      info,
      grants: grant.id ? [grant.id] : [],
      remote
    }
    this.entries.set(id, entry)
    const output = this.outputPath(entry.identity)
    if (await this.exists(output)) {
      this.useOutput(entry, output)
      return { ...entry.snapshot }
    }
    // Remote sources are not probed up front: native playback is tried first and the
    // renderer asks for conversion (or a rebuild) only when playback fails.
    if (!remote && !(CODECS[extension] || []).includes(info?.codec || '')) this.convert(id)
    return { ...entry.snapshot }
  }

  get(id: string): AudioPreviewSnapshot {
    const entry = this.requireEntry(id)
    if (
      entry.job?.status === 'ready' &&
      (entry.output !== entry.job.output || entry.snapshot.status !== 'ready')
    )
      this.useOutput(entry, entry.job.output)
    if (entry.job?.status === 'failed')
      entry.snapshot = { ...entry.snapshot, status: 'failed', error: 'conversion_failed' }
    if (entry.job?.status === 'converting')
      entry.snapshot = { ...entry.snapshot, status: 'converting', progress: entry.job.progress }
    return { ...entry.snapshot }
  }

  convert(id: string, forceTranscode = false): AudioPreviewSnapshot {
    const entry = this.requireEntry(id)
    if (entry.job?.status === 'converting') return this.get(id)
    const output = this.outputPath(entry.identity)
    let job = this.jobs.get(output)
    if (!job || job.status === 'failed') {
      job = { status: 'converting', progress: 0, output }
      this.jobs.set(output, job)
      const currentJob = job
      this.queue = this.queue.then(async () => {
        if (this.disposed) {
          currentJob.status = 'failed'
          return
        }
        try {
          await this.convertSource(entry, currentJob, forceTranscode)
          currentJob.status = 'ready'
          currentJob.progress = 100
        } catch (error) {
          console.error('[AUDIO-PREVIEW] conversion failed:', error)
          currentJob.status = 'failed'
        } finally {
          this.jobs.delete(output)
        }
      })
    }
    entry.job = job
    entry.snapshot = {
      ...entry.snapshot,
      status: 'converting',
      progress: job.progress,
      error: undefined
    }
    return this.get(id)
  }

  release(id: string): void {
    const entry = this.entries.get(id)
    entry?.grants.forEach((grant) => this.deps.resources.release(grant))
    this.entries.delete(id)
  }

  dispose(): void {
    this.disposed = true
    this.downloads.forEach((download) => download.abort())
    this.children.forEach((child) => child.kill())
    for (const id of this.entries.keys()) this.release(id)
  }

  /** Cache is reconstructible and capped at 512 MiB, excluding files in active use. */
  async pruneCache(): Promise<void> {
    await mkdir(this.deps.cacheDirectory, { recursive: true })
    const active = new Set(
      [...this.entries.values()]
        .flatMap((entry) => [entry.output, entry.job?.output])
        .filter((file): file is string => Boolean(file))
    )
    const files = await Promise.all(
      (await readdir(this.deps.cacheDirectory)).map(async (name) => {
        const file = path.join(this.deps.cacheDirectory, name)
        return { file, info: await stat(file) }
      })
    )
    let size = files.reduce((sum, item) => sum + item.info.size, 0)
    for (const { file, info } of files.sort((a, b) => a.info.mtimeMs - b.info.mtimeMs)) {
      if (
        active.has(file) ||
        [...this.jobs.values()].some(
          (job) => job.status === 'converting' && file.startsWith(job.output)
        )
      )
        continue
      if (
        size <= 512 * 1024 * 1024 &&
        Date.now() - info.mtimeMs < 30 * 86400000 &&
        !file.endsWith('.partial.m4a') &&
        !file.endsWith('.download')
      )
        continue
      await rm(file, { force: true })
      size -= info.size
    }
  }

  private requireEntry(id: string): Entry {
    const entry = this.entries.get(id)
    if (!entry) throw new Error('Audio preview is closed')
    return entry
  }

  private outputPath(identity: string): string {
    return path.join(this.deps.cacheDirectory, `${digest(`a1:${identity}`)}.m4a`)
  }

  private async exists(file: string): Promise<boolean> {
    return stat(file).then(
      (info) => info.isFile() && info.size > 0,
      () => false
    )
  }

  private useOutput(entry: Entry, output: string): void {
    const grant = this.deps.resources.grantFile(output, CONVERTED_MIME)
    entry.grants.push(grant.id)
    entry.output = output
    entry.snapshot = {
      ...entry.snapshot,
      url: grant.url,
      mimeType: CONVERTED_MIME,
      codec: 'aac',
      status: 'ready',
      progress: undefined,
      error: undefined,
      converted: true
    }
    void utimes(output, new Date(), new Date()).catch(() => {})
  }

  private fetch(source: string, init: RequestInit): Promise<Response> {
    return (this.deps.fetch || globalThis.fetch)(source, init)
  }

  private async probe(file: string): Promise<AudioInfo> {
    const task = execFileAsync(
      this.deps.ffprobePath,
      [
        '-v',
        'error',
        '-protocol_whitelist',
        'file,pipe',
        '-show_entries',
        'stream=codec_type,codec_name:format=duration',
        '-of',
        'json',
        file
      ],
      { timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true }
    )
    this.children.add(task.child)
    const { stdout } = await task.finally(() => this.children.delete(task.child))
    const parsed = probeSchema.parse(JSON.parse(stdout))
    const audio = parsed.streams.find((stream) => stream.codec_type === 'audio')
    if (!audio?.codec_name) throw new Error('No audio stream')
    return {
      codec: audio.codec_name,
      duration: Number(parsed.format?.duration) || 0
    }
  }

  private async convertSource(
    entry: Entry,
    job: ConversionJob,
    forceRebuild: boolean
  ): Promise<void> {
    await mkdir(this.deps.cacheDirectory, { recursive: true })
    // Keep the .m4a suffix on the temporary file so FFmpeg can pick its muxer by extension.
    const temporary = `${job.output}.partial.m4a`
    const download = `${job.output}.download`
    try {
      if (!forceRebuild && (await this.exists(job.output))) return
      let source = entry.source
      if (entry.remote) {
        const controller = new AbortController()
        this.downloads.add(controller)
        try {
          const response = await this.fetch(source, {
            signal: AbortSignal.any([controller.signal, AbortSignal.timeout(300000)])
          })
          if (!response.ok || !response.body) throw new Error('Audio download failed')
          await pipeline(
            Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
            createWriteStream(download)
          )
          source = download
          entry.info = await this.probe(source)
        } finally {
          this.downloads.delete(controller)
        }
      }
      if (this.disposed) throw new Error('Audio preview closed')
      await new Promise<void>((resolve, reject) => {
        const child = spawn(
          this.deps.ffmpegPath,
          [
            '-nostdin',
            '-y',
            '-v',
            'error',
            '-protocol_whitelist',
            'file,pipe',
            '-i',
            source,
            '-map',
            '0:a:0',
            '-vn',
            '-c:a',
            'aac',
            '-b:a',
            '192k',
            '-movflags',
            '+faststart',
            '-progress',
            'pipe:1',
            '-nostats',
            temporary
          ],
          { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] }
        )
        this.children.add(child)
        let stderr = ''
        let progress = ''
        child.stdout?.on('data', (data: Buffer) => {
          progress += data.toString()
          const lines = progress.split('\n')
          progress = lines.pop() || ''
          for (const line of lines) {
            if (!line.startsWith('out_time_us=')) continue
            if (!entry.info?.duration) {
              job.progress = Math.min(99, job.progress + 1)
              continue
            }
            job.progress = Math.min(
              99,
              Math.max(0, (Number(line.slice(12)) / 1000000 / entry.info.duration) * 100)
            )
          }
        })
        child.stderr?.on('data', (data: Buffer) => {
          stderr = (stderr + data.toString()).slice(-4000)
        })
        child.once('error', reject)
        child.once('close', (code) => {
          this.children.delete(child)
          if (code === 0) resolve()
          else reject(new Error(`FFmpeg exited ${code}: ${stderr}`))
        })
      })
      if (!(await this.exists(temporary))) throw new Error('Empty audio conversion')
      await rename(temporary, job.output)
    } finally {
      await Promise.all([rm(temporary, { force: true }), rm(download, { force: true })])
    }
  }
}
