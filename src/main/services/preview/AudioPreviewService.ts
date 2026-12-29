import { randomUUID, createHash } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { mkdir, stat, rename, rm, readdir, utimes } from 'node:fs/promises'
import path from 'node:path'
import { spawn, execFile, type ChildProcess } from 'node:child_process'
import { promisify } from 'node:util'
import { Readable, Transform } from 'node:stream'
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
type ConversionJob = {
  status: 'converting' | 'ready' | 'failed'
  progress: number
  output: string
  controller: AbortController
}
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
  private queue = Promise.resolve()
  private disposed = false

  constructor(private readonly deps: Deps) {}

  async open(source: string, resumeId?: string): Promise<AudioPreviewSnapshot> {
    if (!isAudioPreviewSource(source)) throw new Error('Unsupported audio format')
    const remote = /^https:\/\//iu.test(source)
    if (!remote && !path.isAbsolute(source))
      throw new Error('Audio source must be an absolute path or HTTPS URL')
    const id = randomUUID()
    let identity = source
    let info: AudioInfo | undefined
    if (!remote) {
      const file = await stat(source)
      if (!file.isFile()) throw new Error('Audio source is unavailable')
      identity = `${source}:${file.size}:${file.mtimeMs}:${file.ctimeMs}`
      // A suspended player can keep its grant only while it represents the same file.
      if (resumeId && this.entries.get(resumeId)?.identity === identity) return this.get(resumeId)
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
    // A remote URL identifies concurrent requests, never the bytes of a past response.
    if (remote) return { ...snapshot }
    const output = this.outputPath(entry.identity)
    if (await this.exists(output)) {
      this.useOutput(entry, output)
      return { ...entry.snapshot }
    }
    if (!(CODECS[extension] || []).includes(info?.codec || '')) this.convert(id)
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
    const key = entry.identity
    let job = this.jobs.get(key)
    if (!job) {
      const pending: ConversionJob = {
        status: 'converting',
        progress: 0,
        output: this.outputPath(key),
        controller: new AbortController()
      }
      job = pending
      this.jobs.set(key, pending)
      this.queue = this.queue.then(async () => {
        try {
          pending.controller.signal.throwIfAborted()
          await this.convertSource(entry, pending, forceTranscode)
          pending.status = 'ready'
          pending.progress = 100
        } catch (error) {
          if (!pending.controller.signal.aborted)
            console.error(
              '[AUDIO-PREVIEW] conversion failed',
              error instanceof Error ? error.name : 'Error'
            )
          pending.status = 'failed'
        } finally {
          if (this.jobs.get(key) === pending) this.jobs.delete(key)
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
    if (!entry) return
    entry.grants.forEach((grant) => this.deps.resources.release(grant))
    this.entries.delete(id)
    const job = entry.job
    if (job?.status !== 'converting') return
    for (const other of this.entries.values()) {
      if (other.job === job) return
    }
    this.jobs.delete(entry.identity)
    job.controller.abort()
  }

  dispose(): void {
    this.disposed = true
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
    // Downloads use the source key until the content digest is known.
    for (const [key, job] of this.jobs) {
      active.add(`${this.outputPath(key)}.download`)
      active.add(`${job.output}.partial.m4a`)
    }
    const files = await Promise.all(
      (await readdir(this.deps.cacheDirectory)).map(async (name) => {
        const file = path.join(this.deps.cacheDirectory, name)
        return { file, info: await stat(file) }
      })
    )
    let size = files.reduce((sum, item) => sum + item.info.size, 0)
    for (const { file, info } of files.sort((a, b) => a.info.mtimeMs - b.info.mtimeMs)) {
      if (active.has(file)) continue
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

  private async probe(file: string, signal?: AbortSignal): Promise<AudioInfo> {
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
      { timeout: 30000, maxBuffer: 1024 * 1024, windowsHide: true, signal }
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
    const { signal } = job.controller
    const download = `${job.output}.download`
    try {
      signal.throwIfAborted()
      if (entry.remote) {
        const response = await this.fetch(entry.source, {
          signal: AbortSignal.any([signal, AbortSignal.timeout(300000)])
        })
        if (!response.ok || !response.body) {
          await response.body?.cancel()
          throw new Error('Audio download failed')
        }
        const hash = createHash('sha256')
        await pipeline(
          Readable.fromWeb(response.body as import('node:stream/web').ReadableStream<Uint8Array>),
          new Transform({
            transform(chunk: Buffer, _encoding, callback) {
              hash.update(chunk)
              callback(null, chunk)
            }
          }),
          createWriteStream(download),
          { signal }
        )
        job.output = this.outputPath(`content:${hash.digest('hex')}`)
      }
      if (!forceRebuild && (await this.exists(job.output))) return
      signal.throwIfAborted()
      const source = entry.remote ? download : entry.source
      const info = entry.remote ? await this.probe(source, signal) : entry.info
      signal.throwIfAborted()
      await this.transcode(source, info?.duration, job)
    } finally {
      if (entry.remote) await rm(download, { force: true })
    }
  }

  private async transcode(
    source: string,
    duration: number | undefined,
    job: ConversionJob
  ): Promise<void> {
    const { signal } = job.controller
    const temporary = `${job.output}.partial.m4a`
    try {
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
          { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }
        )
        this.children.add(child)
        const cancel = (): void => {
          child.kill()
        }
        signal.addEventListener('abort', cancel, { once: true })
        let progress = ''
        child.stdout?.on('data', (data: Buffer) => {
          progress += data.toString()
          const lines = progress.split('\n')
          progress = lines.pop() || ''
          for (const line of lines) {
            if (!line.startsWith('out_time_us=')) continue
            if (!duration) {
              job.progress = Math.min(99, job.progress + 1)
              continue
            }
            job.progress = Math.min(
              99,
              Math.max(0, (Number(line.slice(12)) / 1000000 / duration) * 100)
            )
          }
        })
        child.once('error', reject)
        child.once('close', (code) => {
          signal.removeEventListener('abort', cancel)
          this.children.delete(child)
          if (code === 0) resolve()
          else reject(new Error(`FFmpeg exited ${code}`))
        })
      })
      signal.throwIfAborted()
      if (!(await this.exists(temporary))) throw new Error('Empty audio conversion')
      await rename(temporary, job.output)
    } finally {
      await rm(temporary, { force: true })
    }
  }
}
