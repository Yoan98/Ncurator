import { createCanvas } from '@napi-rs/canvas'
import type { PDFPageProxy } from 'pdfjs-dist/types/src/display/api'

export const renderPdfPage = async (page: PDFPageProxy, area?: import('./index').Bounds) => {
  const baseViewport = page.getViewport({ scale: 1 })
  const region = area ?? { x: 0, y: 0, width: baseViewport.width, height: baseViewport.height }
  const scale = Math.min(2, 3000 / Math.max(region.width, region.height))
  const viewport = page.getViewport({ scale })
  const width = Math.max(1, Math.ceil(region.width * scale))
  const height = Math.max(1, Math.ceil(region.height * scale))
  const canvas = createCanvas(width, height)
  const canvasContext = canvas.getContext('2d')
  await page.render({
    canvas: canvas as unknown as HTMLCanvasElement,
    canvasContext: canvasContext as unknown as CanvasRenderingContext2D,
    transform: [1, 0, 0, 1, -region.x * scale, -region.y * scale],
    viewport
  }).promise
  const bytes = canvas.toBuffer('image/png')
  return { bytes, width, height }
}
