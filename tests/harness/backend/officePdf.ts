import { createRequire } from 'node:module'
import path from 'node:path'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { createCanvas } from '@napi-rs/canvas'
export const readPdf = async (data: Buffer, render: number[] = []) => {
  const task = getDocument({
    data: Uint8Array.from(data),
    cMapPacked: true,
    cMapUrl:
      path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/cmaps/UniGB-UTF16-H.bcmap')) +
      path.sep,
    useSystemFonts: true,
    isEvalSupported: false
  })
  try {
    const doc = await task.promise
    const pages: string[] = []
    const scans: Buffer[] = []
    const marks: number[][] = []
    const fields: {
      page: number
      name: string
      value: string
      appearance: boolean
      rect: number[]
      readOnly: boolean
      kind: string
    }[] = []
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i)

      const content = await page.getTextContent()
      const view = page.getViewport({ scale: 1 })
      for (const item of content.items) {
        if ('str' in item && item.str.includes('ARCH-17')) {
          const [x, y] = view.convertToViewportPoint(item.transform[4], item.transform[5])
          marks.push([i, x / view.width, y / view.height])
        }
      }
      if (render.includes(i) || (render.includes(-1) && i === doc.numPages)) {
        const viewport = page.getViewport({ scale: 320 / view.width })
        const canvas = createCanvas(320, Math.round(viewport.height))
        const context = canvas.getContext('2d')
        await page.render({ canvasContext: context as never, viewport, canvas: canvas as never })
          .promise
        scans.push(Buffer.from(context.getImageData(0, 0, canvas.width, canvas.height).data))
      }
      for (const a of await page.getAnnotations()) {
        if (a.subtype === 'Widget' && a.fieldName)
          fields.push({
            page: i,
            name: a.fieldName,
            rect: a.rect,
            readOnly: !!a.readOnly,
            kind: a.fieldType,
            value: a.fieldValue,
            appearance: !!a.hasAppearance
          })
      }
      pages.push(
        content.items
          .map((item) => ('str' in item ? item.str : ''))
          .join('')
          .replace(/\s/gu, '')
      )
    }

    return { pages, fields, scans, marks }
  } finally {
    await task.destroy()
  }
}
