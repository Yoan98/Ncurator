import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist/types/src/display/api'
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs'
import type { PdfDocumentMetadata, PdfOutlineItem } from './index'
import { normalizePdfText } from './textNormalizer'

const readInfoString = (info: Record<string, unknown>, key: string): string | undefined => {
  const value = info[key]
  return typeof value === 'string' && value.trim() ? value.trim() : undefined
}

export const buildMetadata = (infoValue: unknown): PdfDocumentMetadata => {
  const info =
    infoValue && typeof infoValue === 'object' ? (infoValue as Record<string, unknown>) : {}
  return {
    title: readInfoString(info, 'Title'),
    author: readInfoString(info, 'Author'),
    subject: readInfoString(info, 'Subject'),
    keywords: readInfoString(info, 'Keywords'),
    creator: readInfoString(info, 'Creator'),
    producer: readInfoString(info, 'Producer'),
    creationDate: readInfoString(info, 'CreationDate'),
    modificationDate: readInfoString(info, 'ModDate')
  }
}

const resolveOutlinePageNumber = async (
  document: PDFDocumentProxy,
  destination: string | unknown[] | null | undefined
): Promise<number | undefined> => {
  if (!destination) return undefined
  const resolvedDestination =
    typeof destination === 'string' ? await document.getDestination(destination) : destination
  if (!Array.isArray(resolvedDestination) || !resolvedDestination[0]) return undefined
  const first = resolvedDestination[0]
  if (typeof first === 'number') return first + 1
  if (typeof first !== 'object') return undefined
  try {
    return (
      (await document.getPageIndex(first as Parameters<PDFDocumentProxy['getPageIndex']>[0])) + 1
    )
  } catch {
    return undefined
  }
}

export const buildOutline = async (document: PDFDocumentProxy): Promise<PdfOutlineItem[]> => {
  const rootItems = (await document.getOutline()) || []
  const output: PdfOutlineItem[] = []
  const visit = async (items: typeof rootItems, depth: number): Promise<void> => {
    for (const item of items) {
      output.push({
        title: normalizePdfText(String(item.title || '')) || '未命名书签',
        pageNumber: await resolveOutlinePageNumber(document, item.dest),
        depth
      })
      if (Array.isArray(item.items) && item.items.length > 0) {
        await visit(item.items, depth + 1)
      }
    }
  }
  await visit(rootItems, 1)
  return output
}

export const countPageImages = async (page: PDFPageProxy): Promise<number | null> => {
  try {
    const operators = await page.getOperatorList()
    const imageOps = new Set<number>([
      pdfjs.OPS.paintImageXObject,
      pdfjs.OPS.paintInlineImageXObject,
      pdfjs.OPS.paintImageMaskXObject
    ])
    return operators.fnArray.filter((operator) => imageOps.has(operator)).length
  } catch {
    return null
  }
}
