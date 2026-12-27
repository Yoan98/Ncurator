import { mkdtemp, rm, readdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import { loadVoicePack } from '../../../../src/main/services/voice/VoicePack'

it('requires opt-in, rejects damaged speech packs and respects cancellation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'voice-pack-'))
  const controller = new AbortController()
  const request = vi.fn(async () => new Response(new Uint8Array(256000)))
  const progress = vi.fn()
  const load = (download: boolean) =>
    loadVoicePack(root, 'https://example.test', download, controller.signal, progress, request)
  try {
    expect(await load(false)).toBeNull()
    expect(request).not.toHaveBeenCalled()
    await expect(load(true)).rejects.toThrow('integrity')
    expect(progress).toHaveBeenCalledWith(1)
    expect(await readdir(root)).toEqual([])
    controller.abort()
    await expect(load(true)).rejects.toHaveProperty('name', 'AbortError')
    expect(request).toHaveBeenCalledTimes(1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
