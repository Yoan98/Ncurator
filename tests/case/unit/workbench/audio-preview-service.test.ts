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
const createAudio = async (name: string, encoder: string): Promise<string> => {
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
    'sine=frequency=440:duration=2',
    '-c:a',
    encoder,
    output
  ])
  return output
}

const createService = (overrides: Partial<ConstructorParameters<typeof AudioPreviewService>[0]> = {}) => {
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

    const reopened = await service.open(source)
    expect(reopened).toMatchObject({ status: 'ready', converted: true, codec: 'aac' })

    const later = new Date(Date.now() + 5000)
    await fs.utimes(source, later, later)
    const changed = await service.open(source)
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
    // Count body downloads separately from metadata requests. This does not verify absence of HEAD.
    let downloads = 0
    const { service } = createService({
      fetch: async (_url, init) => {
        if (init?.method === 'HEAD') return new Response(null, { status: 200 })
        downloads++
        return new Response(new Uint8Array(bytes), { status: 200 })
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
    expect(downloads).toBe(0)

    const converting = service.convert(opened.id)
    expect(converting.status).toBe('converting')
    const ready = await waitForReady(service, opened.id)
    expect(ready).toMatchObject({ status: 'ready', converted: true, codec: 'aac' })
    expect(downloads).toBe(1)
    expect(ready.url).toMatch(/^ncurator-preview:\/\//u)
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