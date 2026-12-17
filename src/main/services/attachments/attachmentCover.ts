import { Worker } from 'node:worker_threads'
import { nativeImage, utilityProcess, type UtilityProcess } from 'electron'
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  COVER_FILE_LIMIT,
  supportsDocumentCover,
  supportsPictureCover
} from '../../../shared/attachmentCover'

const entry = fileURLToPath(new URL('./coverProcess.js', import.meta.url))
const cache = new Map<string, string>()
const jobs = new Map<string, AbortController>()
const queue = new Set<() => void>()
let active = 0
let nativePending = 0

// Native providers cannot be aborted. Count outstanding calls even after a caller times out.
async function nativeCover(path: string): Promise<string | null> {
  if (nativePending >= 2) return null
  nativePending++
  try {
    const thumbnail = await nativeImage.createThumbnailFromPath(path, { width: 320, height: 320 })
    // On Retina the logical bounds can be square even for a portrait PNG.
    const image = nativeImage.createFromBuffer(thumbnail.toPNG())
    const { width, height } = image.getSize()
    if (
      image.isEmpty() ||
      (!supportsPictureCover(path) && (width === height || Math.min(width, height) < 48))
    )
      return null
    const resized =
      Math.max(width, height) <= 320
        ? image
        : image.resize(width > height ? { width: 320 } : { height: 320 })
    return 'data:image/png;base64,' + resized.toPNG({ scaleFactor: 1 }).toString('base64')
  } catch {
    return null
  } finally {
    nativePending--
  }
}

function render(path: string, signal: AbortSignal): Promise<string | null> {
  return new Promise((resolve) => {
    let child: UtilityProcess | undefined
    let pdf: Worker | undefined
    let done = false
    const finish = (url: string | null) => {
      if (done) return
      done = true
      clearTimeout(timer)
      signal.removeEventListener('abort', cancel)
      child?.kill()
      void pdf?.terminate()
      resolve(url)
    }
    const cancel = () => finish(null)
    const timer = setTimeout(cancel, 3000)
    signal.addEventListener('abort', cancel, { once: true })
    if (supportsPictureCover(path) || /\.(doc|xls|ppt)$/i.test(path)) {
      void nativeCover(path).then(finish)
      return
    }
    try {
      const receive = (result: Uint8Array | null) =>
        finish(
          result?.length && result.length <= 512 * 1024
            ? 'data:image/png;base64,' + Buffer.from(result).toString('base64')
            : null
        )
      // PDF.js needs a Node worker for its canvas backend, as in the PDF reader.
      if (path.toLowerCase().endsWith('.pdf')) {
        pdf = new Worker(entry, {
          workerData: path,
          resourceLimits: { maxOldGenerationSizeMb: 128 }
        })
        pdf.once('message', receive)
        pdf.once('error', cancel)
        pdf.once('exit', cancel)
        return
      }
      child = utilityProcess.fork(entry, [], {
        serviceName: 'NCurator Attachment Preview',
        execArgv: ['--max-old-space-size=128'],
        stdio: 'ignore'
      })
      child.once('exit', cancel)
      child.on('message', (result: Uint8Array | 'native' | null) => {
        if (done) return
        if (result === 'native') {
          void nativeCover(path).then((url) => {
            if (url) finish(url)
            else if (!done) child?.postMessage('fallback')
          })
        } else {
          receive(result)
        }
      })
      child.postMessage(path)
    } catch {
      cancel()
    }
  })
}

async function cover(path: string, signal: AbortSignal): Promise<string | null> {
  const file = await stat(path)
  if (signal.aborted || !file.isFile() || !file.size || file.size > COVER_FILE_LIMIT) return null
  const key = JSON.stringify([path, file.mtimeMs, file.size])
  const hit = cache.get(key)
  if (hit) return hit
  const url = await render(path, signal)
  if (url && !signal.aborted && url.length <= 512 * 1024) {
    if (cache.size >= 24) cache.delete(cache.keys().next().value!)
    cache.set(key, url)
  }
  return url
}

export function cancelAttachmentCover(id: string): void {
  jobs.get(id)?.abort()
}

export function attachmentCover(path: string, id: string): Promise<string | null> {
  if (
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    (!supportsDocumentCover(path) && !supportsPictureCover(path)) ||
    jobs.has(id) ||
    queue.size >= 32
  )
    return Promise.resolve(null)
  const controller = new AbortController()
  jobs.set(id, controller)
  return new Promise<string | null>((resolve) => {
    const start = () => {
      queue.delete(start)
      active++
      void cover(path, controller.signal)
        .catch(() => null)
        .then(resolve)
        .finally(() => {
          active--
          queue.values().next().value?.()
        })
    }
    if (active < 2) start()
    else {
      queue.add(start)
      controller.signal.addEventListener(
        'abort',
        () => {
          if (queue.delete(start)) resolve(null)
        },
        { once: true }
      )
    }
  }).finally(() => jobs.delete(id))
}
