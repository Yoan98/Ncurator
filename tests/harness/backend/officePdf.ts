import { openPdfReader } from '../../../src/main/services/documentEngines/pdf/reader'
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
      checkbox: boolean
      combo: boolean
      options: string[]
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
            checkbox: !!a.checkBox,
            combo: !!a.combo,
            options: (a.options ?? []).map((item: { displayValue: string }) => item.displayValue),
            value: Array.isArray(a.fieldValue) ? a.fieldValue.join(',') : (a.fieldValue ?? ''),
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

    const attachments = Object.values<{ content: Uint8Array }>(
      (await doc.getAttachments()) ?? {}
    ).map((item) => Buffer.from(item.content))
    return { pages, fields, scans, marks, attachments }
  } finally {
    await task.destroy()
  }
}

// These fixtures contain two Han characters on a light background. A blank field
// or a pair of hollow fallback boxes has at most two strokes per vertical scan.
export async function checkChineseFields(data: Buffer, names: string[]) {
  const task = openPdfReader(Uint8Array.from(data))
  try {
    const page = await (await task.promise).getPage(1)
    const viewport = page.getViewport({ scale: 2 })
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height))
    const context = canvas.getContext('2d')
    await page.render({ canvas: canvas as never, canvasContext: context as never, viewport })
      .promise
    const annotations = await page.getAnnotations()
    for (const name of names) {
      const field = annotations.find((a) => a.fieldName === name)
      if (!field) throw Error('Missing field ' + name)
      const [x, y, u, v] = viewport.convertToViewportRectangle(field.rect)
      const pixels = context.getImageData(
        Math.min(x, u) + 4,
        Math.min(y, v) + 4,
        Math.abs(x - u) - 8,
        Math.abs(y - v) - 8
      )
      let detailed = 0
      for (let col = 0; col < pixels.width; col++) {
        let strokes = 0,
          dark = false
        for (let row = 0; row < pixels.height; row++) {
          const ink = pixels.data[(row * pixels.width + col) * 4] < 180
          if (ink && !dark) strokes++
          dark = ink
        }
        if (strokes >= 3) detailed++
      }
      if (detailed < 3) throw Error('Missing rendered Chinese strokes in ' + name)
    }
  } finally {
    await task.destroy()
  }
}
