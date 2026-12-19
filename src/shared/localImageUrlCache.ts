/**
 * Reference-counted cache for object URLs that show local image files.
 *
 * Renderer `<img src>` needs blob URLs because the page CSP forbids `file:`.
 * The cache is shared across components and keeps a URL alive while any
 * mounted thumbnail, markdown image or lightbox still references it, so a long
 * session with many distinct images never blanks a visible picture.
 */

export const DEFAULT_MAX_LOCAL_IMAGE_URLS = 48

export type LocalImageReference = {
  url: string
  /** Idempotent: drops this holder's reference and lets the URL become evictable. */
  release: () => void
}

export type LocalImageUrlCacheOptions = {
  /** Reads the image bytes, or resolves null when the file is missing or unreadable. */
  readBytes: (filePath: string) => Promise<ArrayBuffer | null>
  createUrl: (buffer: ArrayBuffer, filePath: string) => string
  revokeUrl: (url: string) => void
  maxEntries?: number
}

export type LocalImageUrlCache = {
  acquire: (filePath: string) => Promise<LocalImageReference | null>
  retain: (url: string) => () => void
}

type CachedEntry = {
  url: string
  refs: number
}

type PendingLoad = {
  promise: Promise<CachedEntry | null>
  waiters: number
}

export const createLocalImageUrlCache = (
  options: LocalImageUrlCacheOptions
): LocalImageUrlCache => {
  const maxEntries = options.maxEntries ?? DEFAULT_MAX_LOCAL_IMAGE_URLS
  const entries = new Map<string, CachedEntry>()
  const pendingLoads = new Map<string, PendingLoad>()

  /** Drops the least recently inserted unreferenced entries above the capacity. */
  const evictUnreferenced = (): void => {
    if (entries.size <= maxEntries) return
    for (const [filePath, entry] of entries) {
      if (entries.size <= maxEntries) return
      if (entry.refs > 0) continue
      entries.delete(filePath)
      options.revokeUrl(entry.url)
    }
  }

  const createReference = (entry: CachedEntry): LocalImageReference => {
    let released = false
    return {
      url: entry.url,
      release: () => {
        if (released) return
        released = true
        entry.refs = Math.max(0, entry.refs - 1)
        evictUnreferenced()
      }
    }
  }

  const load = async (filePath: string, pending: PendingLoad): Promise<CachedEntry | null> => {
    try {
      const buffer = await options.readBytes(filePath)
      if (!buffer) return null
      const url = options.createUrl(buffer, filePath)
      // Every waiter that joined while the read was pending owns one reference.
      const entry: CachedEntry = { url, refs: pending.waiters }
      entries.set(filePath, entry)
      evictUnreferenced()
      return entry
    } catch {
      return null
    } finally {
      pendingLoads.delete(filePath)
    }
  }

  const acquire = (filePath: string): Promise<LocalImageReference | null> => {
    const cached = entries.get(filePath)
    if (cached) {
      cached.refs += 1
      return Promise.resolve(createReference(cached))
    }

    const existing = pendingLoads.get(filePath)
    if (existing) {
      existing.waiters += 1
      return existing.promise.then((entry) => (entry ? createReference(entry) : null))
    }

    const pending: PendingLoad = { waiters: 1, promise: Promise.resolve(null) }
    pending.promise = load(filePath, pending)
    pendingLoads.set(filePath, pending)
    return pending.promise.then((entry) => (entry ? createReference(entry) : null))
  }

  /**
   * Pins an already displayed cache URL (for example while a lightbox shows a
   * thumbnail that outlives its source component). Returns a no-op release for
   * URLs that do not belong to this cache.
   */
  const retain = (url: string): (() => void) => {
    if (!url.startsWith('blob:')) return () => undefined
    for (const entry of entries.values()) {
      if (entry.url !== url) continue
      entry.refs += 1
      return createReference(entry).release
    }
    return () => undefined
  }

  return { acquire, retain }
}
