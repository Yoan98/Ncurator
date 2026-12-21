import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import type { PDFDocument } from 'mupdf'
import type { PdfReview, PdfReviewRegion, PdfReviewSide } from '../../../../../shared/pdfReview'
import { backend, prepare } from '../../../documentEngines/pdf/native'
import { alignPages, type PageIdentity } from './matching'
import { details, detailChanges, drawPage, visualChanges } from './regions'

type Snapshot = PageIdentity & {
  side: PdfReviewSide
  geometry: string
  details: ReturnType<typeof details>
}
const hash = (data: Uint8Array | string) => createHash('sha256').update(data).digest('hex')

async function inspect(doc: PDFDocument, dir: string, images: Set<string>) {
  const pages: Snapshot[] = []
  for (let i = 0; i < doc.countPages(); i++) {
    const page = doc.loadPage(i)
    try {
      const pix = drawPage(page)
      const png = Buffer.from(pix.asPNG())
      const side = {
        page: i + 1,
        width: pix.getWidth(),
        height: pix.getHeight(),
        image: hash(png) + '.png'
      }
      pix.destroy()
      if (!images.has(side.image)) {
        await fs.writeFile(path.join(dir, side.image), png)
        const thumb = drawPage(page, 220)
        try {
          await fs.writeFile(path.join(dir, 'thumb-' + side.image), Buffer.from(thumb.asPNG()))
        } finally {
          thumb.destroy()
        }
        images.add(side.image)
      }
      const structured = page.toStructuredText('')
      const text = structured.asText().trim()
      structured.destroy()
      const items = details(page)
      const node = doc.findPage(i)
      const geometry = JSON.stringify([
        page.getBounds(),
        node.getInheritable('Rotate').asNumber(),
        node.getInheritable('CropBox').toString()
      ])
      pages.push({
        page: i + 1,
        side,
        object: node.asIndirect(),
        text,
        geometry,
        details: items,
        key: hash(JSON.stringify([side.image, text, geometry, items]))
      })
    } finally {
      page.destroy()
    }
  }
  return pages
}

function changes(old: PDFDocument, next: PDFDocument, a: Snapshot, b: Snapshot) {
  const result = detailChanges(a.details, b.details)
  if (a.geometry !== b.geometry || a.side.width !== b.side.width || a.side.height !== b.side.height)
    result.push({ kind: 'page' })
  else if (a.side.image !== b.side.image) {
    const left = old.loadPage(a.page - 1),
      right = next.loadPage(b.page - 1)
    try {
      result.push(...visualChanges(left, right, result))
    } finally {
      left.destroy()
      right.destroy()
    }
  }
  if (a.text !== b.text && !result.some((r) => r.kind === 'text')) {
    result.push({ kind: 'text', from: a.text, to: b.text })
  }
  return result
}

function properties(old: PDFDocument, next: PDFDocument) {
  const result: PdfReviewRegion[] = []
  for (const key of ['Title', 'Author', 'Subject', 'Keywords', 'Creator', 'Producer']) {
    const from = old.getMetaData('info:' + key),
      to = next.getMetaData('info:' + key)
    if (from !== to) result.push({ kind: 'property', name: key, from, to })
  }
  const outline = (doc: PDFDocument) => JSON.stringify(doc.loadOutline() ?? [], null, 2)
  const from = outline(old),
    to = outline(next)
  if (from !== to) result.push({ kind: 'bookmark', from, to })
  const attachments = (doc: PDFDocument) =>
    new Map(
      Object.entries(doc.getEmbeddedFiles()).map(([name, ref]) => {
        const data = doc.getEmbeddedFileContents(ref)
        try {
          return [name, data ? hash(data.asUint8Array()) : ''] as const
        } finally {
          data?.destroy()
        }
      })
    )
  const a = attachments(old),
    b = attachments(next)
  for (const name of new Set([...a.keys(), ...b.keys()])) {
    if (a.get(name) !== b.get(name))
      result.push({ kind: 'attachment', name, from: a.get(name), to: b.get(name) })
  }
  return result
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
  await prepare()
  const { PDFDocument } = backend()
  const next = new PDFDocument(after)
  const old = before ? new PDFDocument(before) : undefined
  try {
    const images = new Set<string>()
    const a = old ? await inspect(old, reviewDir, images) : []
    const b = await inspect(next, reviewDir, images)
    const review: PdfReview = {
      version: 1,
      afterChecksum: hash(after),
      created: !old,
      properties: old ? properties(old, next) : [],
      pages: []
    }
    let insertCount = review.properties.length,
      deleteCount = 0
    for (const { before: l, after: r, moved } of alignPages(a, b)) {
      const regions = l && r && l.key !== r.key ? changes(old!, next, l, r) : []
      if (!r) deleteCount++
      else if (!l) insertCount++
      else insertCount += regions.length + Number(moved)
      review.pages.push({ before: l?.side, after: r?.side, moved, regions })
    }
    const changeCount = insertCount + deleteCount
    const previewPath = path.join(reviewDir, 'manifest.json')
    if (changeCount) await fs.writeFile(previewPath, JSON.stringify(review))
    return {
      changed: changeCount > 0,
      changeCount,
      insertCount,
      deleteCount,
      previewPath: changeCount ? previewPath : undefined
    }
  } finally {
    next.destroy()
    old?.destroy()
  }
}
