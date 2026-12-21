import fs from 'node:fs/promises'
import path from 'node:path'
import type { PDFDocument } from 'mupdf'
import {
  backend,
  prepare,
  placeImage,
  snapshot,
  drawText,
  append,
  rectangle
} from '../../../documentEngines/pdf/native'

function preview(doc: PDFDocument, index: number) {
  const page = doc.loadPage(index)
  const [x, y, r, b] = page.getBounds()
  const scale = Math.min(2, 1800 / Math.max(r - x, b - y))
  const lib = backend()
  const pixels = page.toPixmap(
    lib.Matrix.scale(scale, scale),
    lib.ColorSpace.DeviceRGB,
    false,
    true
  )
  const text = page.toStructuredText('')
  try {
    return {
      width: pixels.getWidth(),
      height: pixels.getHeight(),
      rgb: Buffer.from(pixels.getPixels()),
      png: Buffer.from(pixels.asPNG()),
      text: text.asText().replace(/\s+/g, ' ').trim(),
      details: JSON.stringify([
        page.getLinks().map((l) => [l.getBounds(), l.getURI()]),
        page.getWidgets().map((w) => [w.getName(), w.getValue()]),
        page.getAnnotations().map((a) => [a.getType(), a.getContents()])
      ])
    }
  } finally {
    pixels.destroy()
    text.destroy()
    page.destroy()
  }
}
type View = ReturnType<typeof preview>
function delta(a: View, b: View) {
  if (a.width !== b.width || a.height !== b.height) return undefined
  let left = a.width,
    top = a.height,
    right = -1,
    bottom = -1
  for (let i = 0; i < a.rgb.length; i += 3) {
    if (a.rgb[i] === b.rgb[i] && a.rgb[i + 1] === b.rgb[i + 1] && a.rgb[i + 2] === b.rgb[i + 2])
      continue
    const x = (i / 3) % a.width,
      y = Math.floor(i / 3 / a.width)
    left = Math.min(x, left)
    top = Math.min(y, top)
    right = Math.max(x, right)
    bottom = Math.max(y, bottom)
  }
  if (right >= 0) return { left, top, width: right - left + 1, height: bottom - top + 1 }
  return undefined
}

function pair(doc: PDFDocument, from: number, to: number, a?: View, b?: View) {
  const pageNode = doc.addPage([0, 0, 1140, 846], 0, {}, '')
  doc.insertPage(-1, pageNode)
  const page = doc.loadPage(doc.countPages() - 1)
  const diff = a && b ? delta(a, b) : undefined
  let first = 0
  if (a && b && a.text !== b.text) while (a.text[first] === b.text[first]) first++
  for (const [side, view] of [a, b].entries()) {
    if (!view) continue
    const x = 18 + side * 570
    const scale = Math.min(534 / view.width, 750 / view.height)
    const ink = side ? '#00755C' : '#A43527'
    drawText(
      doc,
      page,
      (side ? '修改后  ' : '修改前  ') + '第 ' + ((side ? to : from) + 1) + ' 页',
      { x, y: 8, fontSize: 14, color: ink }
    )
    placeImage(doc, page, view.png, {
      x,
      y: 36,
      width: view.width * scale,
      height: view.height * scale
    })
    if (diff)
      append(
        doc,
        page,
        (side ? '0 .46 .36' : '.64 .21 .15') +
          ' RG 1 w ' +
          rectangle({
            x: x + diff.left * scale - 3,
            y: 36 + diff.top * scale - 3,
            width: diff.width * scale + 6,
            height: diff.height * scale + 6
          }) +
          ' S'
      )
    if (a && b && (a.text !== b.text || a.details !== b.details)) {
      const text =
        a.text !== b.text
          ? view.text.slice(Math.max(0, first - 15), first + 24)
          : '链接、表单或批注有变更'
      if (text)
        try {
          drawText(doc, page, text, { x, y: 798, fontSize: 12, color: ink })
        } catch {
          drawText(doc, page, '页面文字有变更', { x, y: 798, fontSize: 12, color: ink })
        }
    }
  }
}

export async function materializePdfReview({
  before,
  after,
  reviewDir
}: {
  before?: Buffer
  after: Buffer
  reviewDir: string
}) {
  const previewPath = path.join(reviewDir, 'review.pdf')
  await prepare()
  const { PDFDocument } = backend()
  const next = new PDFDocument(after)
  const old = before ? new PDFDocument(before) : undefined
  const out = new PDFDocument()
  try {
    if (!old) {
      await fs.writeFile(previewPath, after)
      return {
        changed: true,
        changeCount: next.countPages(),
        insertCount: next.countPages(),
        deleteCount: 0,
        previewPath
      }
    }
    const indices = new Map(
      Array.from({ length: old.countPages() }, (_, i) => [old.findPage(i).asIndirect(), i])
    )
    let insertCount = 0
    for (let i = 0; i < next.countPages(); i++) {
      const id = next.findPage(i).asIndirect()
      const j = indices.get(id)
      const a = j === undefined ? undefined : preview(old, j)
      indices.delete(id)
      const b = preview(next, i)
      if (a && i === j && a.png.equals(b.png) && a.text === b.text && a.details === b.details)
        continue
      if (!a) insertCount++
      pair(out, j ?? -1, i, a, b)
    }
    for (const j of indices.values()) pair(out, j, -1, preview(old, j))
    const keys = ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer']
    const edits = keys.filter((k) => old.getMetaData('info:' + k) !== next.getMetaData('info:' + k))
    if (JSON.stringify(old.loadOutline()) !== JSON.stringify(next.loadOutline()))
      edits.push('Outline')
    if (edits.length) {
      out.insertPage(-1, out.addPage([0, 0, 600, 350], 0, {}, ''))
      const page = out.loadPage(out.countPages() - 1)
      drawText(out, page, '文档属性变更', { x: 18, y: 18, fontSize: 15 })
      for (const [i, key] of edits.entries()) {
        const value = (d: PDFDocument) => d.getMetaData('info:' + key) ?? ''
        const line = key + '   ' + value(old).slice(0, 16) + '  →  ' + value(next).slice(0, 16)
        try {
          drawText(out, page, line, { x: 18, y: 60 + i * 35, fontSize: 12 })
        } catch {
          drawText(out, page, key, { x: 18, y: 60 + i * 35, fontSize: 12 })
        }
      }
    }
    const changeCount = out.countPages()
    if (changeCount) await fs.writeFile(previewPath, snapshot(out))
    return {
      changed: changeCount > 0,
      changeCount,
      insertCount,
      deleteCount: indices.size,
      previewPath: changeCount ? previewPath : undefined
    }
  } finally {
    next.destroy()
    old?.destroy()
    out.destroy()
  }
}
