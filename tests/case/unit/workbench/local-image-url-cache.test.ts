import { describe, expect, it, vi } from 'vitest'
import { createLocalImageUrlCache } from '../../../../src/shared/localImageUrlCache'

const createCache = (maxEntries = 2) => {
  let created = 0
  const revoked: string[] = []
  const reads = new Map<string, ArrayBuffer | null>()
  const readBytes = vi.fn(async (filePath: string) =>
    reads.has(filePath) ? reads.get(filePath)! : new ArrayBuffer(1)
  )
  const cache = createLocalImageUrlCache({
    readBytes,
    createUrl: () => `blob:image-${++created}`,
    revokeUrl: (url) => revoked.push(url),
    maxEntries
  })
  return { cache, revoked, reads, readBytes }
}

describe('local image url cache', () => {
  it('reuses one blob url and counts every holder', async () => {
    const { cache, revoked, readBytes } = createCache(1)
    const first = await cache.acquire('a.png')
    const second = await cache.acquire('a.png')
    expect(first?.url).toBe('blob:image-1')
    expect(second?.url).toBe('blob:image-1')
    expect(readBytes).toHaveBeenCalledTimes(1)

    first?.release()
    // Idempotent release must not drop the second holder's pin.
    first?.release()
    const other = await cache.acquire('b.png')
    expect(other?.url).toBe('blob:image-2')
    expect(revoked).toEqual([])

    second?.release()
    expect(revoked).toEqual(['blob:image-1'])
  })

  it('keeps pinned entries past capacity and evicts them once released', async () => {
    const { cache, revoked } = createCache(2)
    const pinned = await cache.acquire('a.png')
    await cache.acquire('b.png')
    const newest = await cache.acquire('c.png')
    expect(revoked).toEqual([])

    pinned?.release()
    expect(revoked).toEqual(['blob:image-1'])
    newest?.release()
    expect(revoked).toEqual(['blob:image-1'])
  })

  it('never evicts holders that are still referenced, however large the cache grows', async () => {
    const { cache, revoked } = createCache(2)
    const held = await Promise.all(['a.png', 'b.png', 'c.png'].map((path) => cache.acquire(path)))
    expect(held.every(Boolean)).toBe(true)
    expect(revoked).toEqual([])

    // Releasing the oldest holder immediately frees room for the excess entry.
    held[0]?.release()
    expect(revoked).toEqual(['blob:image-1'])
  })

  it('gives every concurrent waiter its own reference', async () => {
    const { cache, revoked, readBytes } = createCache(1)
    let resolveRead!: (value: ArrayBuffer | null) => void
    const slowRead = new Promise<ArrayBuffer | null>((resolve) => {
      resolveRead = resolve
    })
    readBytes.mockImplementationOnce(() => slowRead)

    const first = cache.acquire('slow.png')
    const second = cache.acquire('slow.png')
    resolveRead(new ArrayBuffer(1))
    const [a, b] = await Promise.all([first, second])

    expect(readBytes).toHaveBeenCalledTimes(1)
    expect(a?.url).toBe(b?.url)
    const other = await cache.acquire('other.png')
    expect(other?.url).toBe('blob:image-2')
    a?.release()
    b?.release()
    expect(revoked).toEqual(['blob:image-1'])
  })

  it('retains a displayed url for the lightbox independently of the cache entry', async () => {
    const { cache, revoked } = createCache(2)
    const thumbnail = await cache.acquire('a.png')
    expect(thumbnail).not.toBeNull()
    const releaseLightbox = cache.retain(thumbnail!.url)
    await cache.acquire('b.png')
    await cache.acquire('c.png')
    thumbnail!.release()
    expect(revoked).toEqual([])

    // Retaining an unknown or foreign url is a harmless no-op.
    const noop = cache.retain('blob:not-in-cache')
    noop()
    expect(cache.retain('https://example.com/a.png')).toBeTypeOf('function')

    releaseLightbox()
    releaseLightbox()
    expect(revoked).toEqual(['blob:image-1'])
  })

  it('returns null for unreadable files without poisoning later loads', async () => {
    const { cache, readBytes } = createCache(1)
    readBytes.mockRejectedValueOnce(new Error('missing'))
    expect(await cache.acquire('missing.png')).toBeNull()

    const recovered = await cache.acquire('missing.png')
    expect(recovered?.url).toBe('blob:image-1')
  })
})
