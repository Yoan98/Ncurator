/**
 * Blob URL cache for local image files.
 *
 * `<img src="…">` cannot point at a local path: the renderer CSP allows
 * `img-src 'self' data: blob: http: https:` but not `file:`, so bytes are read
 * through the preload bridge and exposed as blob URLs.
 *
 * The cache is process-wide and insertion-ordered because assistant markdown
 * re-renders on every streamed token: the same image must not trigger a new IPC
 * read per render. Reference counting lives in `shared/localImageUrlCache` so
 * unit tests can cover eviction without a DOM.
 */

import { imageMimeFromPath } from '../../../shared/imageFiles'
import {
  createLocalImageUrlCache,
  type LocalImageReference
} from '../../../shared/localImageUrlCache'

export type { LocalImageReference }

const readLocalImageBytes = async (filePath: string): Promise<ArrayBuffer | null> => {
  if (!(await window.api.fileExists(filePath))) return null
  const bytes = await window.api.readFile(filePath)
  const buffer = new ArrayBuffer(bytes.byteLength)
  new Uint8Array(buffer).set(bytes)
  return buffer
}

const cache = createLocalImageUrlCache({
  readBytes: readLocalImageBytes,
  createUrl: (buffer, filePath) =>
    URL.createObjectURL(new Blob([buffer], { type: imageMimeFromPath(filePath) })),
  revokeUrl: (url) => URL.revokeObjectURL(url)
})

/**
 * Loads a local image and pins its blob URL until the returned reference is
 * released. Resolves to null when the file is missing or unreadable.
 */
export const acquireLocalImageUrl = cache.acquire

/**
 * Pins an already displayed cache URL (for example while a lightbox shows a
 * thumbnail that outlives its source component).
 */
export const retainLocalImageUrl = cache.retain
