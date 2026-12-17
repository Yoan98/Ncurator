import { parentPort, workerData } from 'node:worker_threads'
import { open } from 'node:fs/promises'
import { extname } from 'node:path'
import { createCanvas } from '@napi-rs/canvas'
import { COVER_FILE_LIMIT } from '../../../shared/attachmentCover'
import { checkOfficeArchive, COVER_EDGE, renderOfficeCover } from './officeCover'

async function pdfCover(data: Uint8Array): Promise<Buffer> {
  const pdf = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = pdf.getDocument({
    data,
    isEvalSupported: false,
    maxImageSize: 8_000_000,
    canvasMaxAreaInBytes: 32 * 1024 * 1024
  })
  try {
    const page = await (await task.promise).getPage(1)
    const base = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({ scale: COVER_EDGE / Math.max(base.width, base.height) })
    const { width, height } = viewport
    if (!(width > 0 && height > 0 && width <= COVER_EDGE + 0.01 && height <= COVER_EDGE + 0.01))
      throw new Error('Invalid PDF viewport')
    const canvas = createCanvas(
      Math.min(COVER_EDGE, Math.ceil(width)),
      Math.min(COVER_EDGE, Math.ceil(height))
    )
    await page.render({
      canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: canvas.getContext('2d') as unknown as CanvasRenderingContext2D,
      viewport
    }).promise
    return canvas.toBuffer('image/png')
  } finally {
    await task.destroy()
  }
}

async function generate(filePath: string): Promise<Buffer | null> {
  const ext = extname(filePath).toLowerCase()
  const file = await open(filePath, 'r')
  let bytes: Uint8Array
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size > COVER_FILE_LIMIT) return null
    bytes = new Uint8Array(stat.size)
    if ((await file.read(bytes)).bytesRead !== stat.size) return null
  } finally {
    await file.close()
  }
  if (ext === '.pdf') return pdfCover(bytes)
  checkOfficeArchive(bytes)
  if (ext !== '.pptx') {
    // Prefer the system's actual document layout. Continue locally if only an icon is available.
    process.parentPort.postMessage('native')
    await new Promise<void>((resolve) => process.parentPort.once('message', () => resolve()))
  }
  return renderOfficeCover(bytes, ext)
}

if (parentPort) {
  const port = parentPort
  void generate(workerData).then(
    (image) => port.postMessage(image),
    () => port.postMessage(null)
  )
} else {
  process.parentPort.once('message', ({ data }: { data: string }) => {
    void generate(data).then(
      (image) => process.parentPort.postMessage(image),
      () => process.parentPort.postMessage(null)
    )
  })
}
