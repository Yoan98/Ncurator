import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import ffmpeg from 'ffmpeg-static'
import ffprobe from '@ffprobe-installer/ffprobe'
import { afterEach, describe, expect, it } from 'vitest'
import { AudioPreviewService } from '../../../../src/main/services/preview/AudioPreviewService'
import { PreviewResourceService } from '../../../../src/main/services/preview/PreviewResourceService'
import type { AudioPreviewSnapshot } from '../../../../src/shared/preview'

const run = promisify(execFile)
const directories: string[] = []
const services: AudioPreviewService[] = []

/** Generates real audio with the bundled ffmpeg so probing and conversion are exercised. */
const createAudio = async (name: string, encoder: string, seconds = 2): Promise<string> => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-audio-preview-'))
  directories.push(directory)
  const output = path.join(directory, name)
  await run(ffmpeg || '', [
    '-nostdin',
    '-y',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    `sine=frequency=440:duration=${seconds}`,
    '-c:a',
    encoder,
    output
  ])
  return output
}

const createService = (
  overrides: Partial<ConstructorParameters<typeof AudioPreviewService>[0]> = {}
) => {
  const cacheDirectory = path.join(
    os.tmpdir(),
    `ncurator-audio-cache-${Date.now()}-${Math.random().toString(36).slice(2)}`
  )
  directories.push(cacheDirectory)
  const resources = new PreviewResourceService()
  const service = new AudioPreviewService({
    resources,
    cacheDirectory,
    ffmpegPath: ffmpeg || '',
    ffprobePath: ffprobe.path,
    ...overrides
  })
  services.push(service)
  return { service, resources, cacheDirectory }
}

const waitForReady = async (
  service: AudioPreviewService,
  id: string
): Promise<AudioPreviewSnapshot> => {
  const deadline = Date.now() + 20_000
  for (;;) {
    const snapshot = service.get(id)
    if (snapshot.status !== 'converting') return snapshot
    if (Date.now() > deadline) throw new Error('Audio conversion did not settle in time')
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
}

afterEach(async () => {
  services.splice(0).forEach((service) => service.dispose())
  await Promise.all(
    directories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true }))
  )
})

describe('AudioPreviewService', () => {
  it('serves natively supported audio straight from its grant', async () => {
    const source = await createAudio('voice.mp3', 'libmp3lame')
    const { service, resources, cacheDirectory } = createService()

    const snapshot = await service.open(source)
    expect(snapshot).toMatchObject({
      status: 'ready',
      mimeType: 'audio/mpeg',
      codec: 'mp3',
      converted: false
    })
    expect(snapshot.duration).toBeGreaterThan(1.5)
    expect(snapshot.url).toMatch(/^ncurator-preview:\/\//u)
    expect(await fs.readdir(cacheDirectory).catch(() => [])).toEqual([])

    const response = await resources.handle(new Request(snapshot.url))
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('audio/mpeg')

    service.release(snapshot.id)
    expect((await resources.handle(new Request(snapshot.url))).status).toBe(404)
  })

  it('converts unsupported codecs once and reuses the cached output', async () => {
    const source = await createAudio('recording.m4a', 'alac')
    const { service, resources, cacheDirectory } = createService()

    const opened = await service.open(source)
    expect(opened.status).toBe('converting')
    const ready = await waitForReady(service, opened.id)
    expect(ready).toMatchObject({
      status: 'ready',
      mimeType: 'audio/mp4',
      codec: 'aac',
      converted: true
    })
    expect(ready.url).not.toBe(opened.url)
    expect((await fs.readdir(cacheDirectory)).filter((name) => name.endsWith('.m4a'))).toHaveLength(
      1
    )
    const converted = await resources.handle(new Request(ready.url))
    expect(converted.status).toBe(200)
    expect(converted.headers.get('content-type')).toBe('audio/mp4')

    expect(await service.open(source, ready.id)).toEqual(ready)
    const reopened = await service.open(source)
    expect(reopened).toMatchObject({ status: 'ready', converted: true, codec: 'aac' })

    const later = new Date(Date.now() + 5000)
    await fs.utimes(source, later, later)
    const changed = await service.open(source, ready.id)
    expect(changed.id).not.toBe(ready.id)
    expect(changed.status).toBe('converting')
  })

  it('shares one conversion between concurrent requests for the same source', async () => {
    const source = await createAudio('meeting.wav', 'adpcm_ms')
    const { service } = createService()

    const first = await service.open(source)
    const second = await service.open(source)
    expect(first.status).toBe('converting')
    const [a, b] = await Promise.all([
      waitForReady(service, first.id),
      waitForReady(service, second.id)
    ])
    expect(a.converted && b.converted).toBe(true)
    // Each open gets its own revocable grant, both pointing at the shared converted file.
    expect(new URL(a.url).pathname).toBe(new URL(b.url).pathname)
    expect(a.url).not.toBe(b.url)
  })

  it('rejects unsupported formats, relative paths and missing files', async () => {
    const { service } = createService()

    await expect(service.open('/tmp/readme.txt')).rejects.toThrow('Unsupported audio format')
    await expect(service.open('relative.mp3')).rejects.toThrow('absolute path')
    await expect(service.open('/tmp/ncurator-missing-audio.mp3')).rejects.toThrow()
  })

  it('returns the HTTPS URL directly and downloads the media body only for conversion', async () => {
    const bytes = await fs.readFile(await createAudio('remote.wav', 'pcm_s16le'))
    const methods: string[] = []
    const { service } = createService({
      fetch: async (_url, init) => {
        methods.push(init?.method ?? 'GET')
        return new Response(new Uint8Array(bytes), { status: 200, headers: { etag: 'unchanged' } })
      }
    })

    const opened = await service.open('https://media.example.com/talk.wav')
    expect(opened).toMatchObject({
      status: 'ready',
      url: 'https://media.example.com/talk.wav',
      mimeType: 'audio/wav',
      converted: false
    })
    expect(opened.duration).toBeUndefined()
    expect(methods).toEqual([])

    const converting = service.convert(opened.id)
    expect(converting.status).toBe('converting')
    const ready = await waitForReady(service, opened.id)
    expect(ready).toMatchObject({ status: 'ready', converted: true, codec: 'aac' })
    expect(methods).toEqual(['GET'])
    expect(ready.url).toMatch(/^ncurator-preview:\/\//u)
  })

  it('reuses converted content and invalidates it even when the URL and metadata stay the same', async () => {
    const bytes = await fs.readFile(await createAudio('remote.wav', 'pcm_s16le'))
    const { service, cacheDirectory } = createService({
      fetch: async () => new Response(new Uint8Array(bytes), { headers: { etag: 'unchanged' } })
    })
    const convert = async () => {
      const opened = await service.open('https://media.example.com/file.wav')
      expect(opened.converted).toBe(false)
      service.convert(opened.id)
      const ready = await waitForReady(service, opened.id)
      expect(ready.converted).toBe(true)
      service.release(opened.id)
      return new URL(ready.url).pathname
    }
    const first = await convert()
    const [file] = await fs.readdir(cacheDirectory)
    const original = await fs.stat(path.join(cacheDirectory, file))
    expect(await convert()).toBe(first)
    expect((await fs.stat(path.join(cacheDirectory, file))).ino).toBe(original.ino)
    bytes[bytes.length - 1] ^= 1
    expect(await convert()).not.toBe(first)
    expect(await fs.readdir(cacheDirectory)).toHaveLength(2)
  })

  it('cancels only after the last consumer leaves and allows an immediate fresh conversion', async () => {
    const bytes = await fs.readFile(await createAudio('remote.wav', 'pcm_s16le'))
    const requests: string[] = []
    const signals: AbortSignal[] = []
    const { service, cacheDirectory } = createService({
      fetch: async (url, init) => {
        requests.push(url)
        if (requests.length > 1) return new Response(new Uint8Array(bytes))
        signals.push(init!.signal!)
        return new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(new Uint8Array([1, 2, 3]))
            }
          })
        )
      }
    })
    const source = 'https://media.example.com/shared.wav'
    const first = await service.open(source)
    const second = await service.open(source)
    service.convert(first.id)
    service.convert(second.id)
    await expect.poll(async () => (await fs.readdir(cacheDirectory).catch(() => [])).length).toBe(1)
    await service.pruneCache()
    expect(await fs.readdir(cacheDirectory)).toEqual([expect.stringMatching(/\.download$/)])
    service.release(first.id)
    expect(signals[0].aborted).toBe(false)
    const queued = await service.open('https://media.example.com/unused.wav')
    service.convert(queued.id)
    service.release(queued.id)
    service.release(second.id)
    expect(signals[0].aborted).toBe(true)

    const next = await service.open(source)
    service.convert(next.id)
    expect((await waitForReady(service, next.id)).converted).toBe(true)
    expect(requests).toEqual([source, source])
    expect(await fs.readdir(cacheDirectory)).toEqual([expect.stringMatching(/^[a-f0-9]+\.m4a$/)])
  })

  it('stops active FFmpeg work and removes its partial file when a preview closes', async () => {
    // Give the encoder enough work to observe the partial file before it can finish.
    const source = await createAudio('long.wav', 'adpcm_ms', 180)
    const { service, cacheDirectory } = createService()
    const preview = await service.open(source)
    expect(preview.status).toBe('converting')
    await expect
      .poll(
        async () =>
          (await fs.readdir(cacheDirectory).catch(() => [])).some((name) =>
            name.endsWith('.partial.m4a')
          ),
        { interval: 10, timeout: 5000 }
      )
      .toBe(true)
    service.release(preview.id)
    await expect.poll(() => fs.readdir(cacheDirectory), { timeout: 5000 }).toEqual([])
  })

  it('reports conversion failure instead of hanging', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-audio-broken-'))
    directories.push(directory)
    const source = path.join(directory, 'broken.m4a')
    await fs.writeFile(source, 'not audio at all')
    const { service } = createService()

    await expect(service.open(source)).rejects.toThrow()
  })

  it('prunes stale cache files while keeping active ones', async () => {
    const source = await createAudio('keep.mp3', 'libmp3lame')
    const { service, cacheDirectory } = createService()
    await fs.mkdir(cacheDirectory, { recursive: true })
    const stale = path.join(cacheDirectory, 'stale.m4a')
    await fs.writeFile(stale, 'old')
    const old = new Date(Date.now() - 40 * 86400000)
    await fs.utimes(stale, old, old)
    const snapshot = await service.open(source)

    await service.pruneCache()
    expect(await fs.readdir(cacheDirectory)).toEqual([])
    expect((await service.get(snapshot.id)).status).toBe('ready')
  })
})
