import { createHash } from 'node:crypto'
import { FileBinding } from '../documentEngines/runtime/file'
import fs from 'node:fs/promises'
import { loadDocxBundle } from '../documentEngines/word/adapters/ooxml/nodeIndex'
import path from 'node:path'
import type { DocumentSelectionNode } from '../../../shared/types'
import { MAX_EXCEL_SELECTION_CELLS } from '../../../shared/documentSelection'

const integer = (value: number, min = 0): boolean => Number.isSafeInteger(value) && value >= min
const fail = (): never => {
  throw new Error('文档选区无效，请重新选择')
}
export function validateDocumentSelection(node: DocumentSelectionNode): void {
  if (
    typeof node.id !== 'string' ||
    !node.id ||
    !integer(node.number, 1) ||
    typeof node.filePath !== 'string' ||
    !path.isAbsolute(node.filePath) ||
    typeof node.selectedText !== 'string' ||
    typeof node.contextBefore !== 'string' ||
    typeof node.contextAfter !== 'string' ||
    !Array.isArray(node.children) ||
    node.children.some((child) => !child || (child.kind !== 'text' && child.kind !== 'reference'))
  )
    fail()
  const ext = path.extname(node.filePath).toLowerCase()
  const a = node.anchor
  if (!a) {
    if (ext !== '.docx' || !node.selectedText.trim()) fail()
    return
  }
  if (a.kind === 'text') {
    if (
      !integer(a.start) ||
      !integer(a.end, a.start + 1) ||
      !integer(a.startLine, 1) ||
      !integer(a.endLine, a.startLine) ||
      typeof a.sourceText !== 'string' ||
      !a.sourceText ||
      !node.selectedText.trim() ||
      ['.docx', '.pdf', '.pptx', '.xlsx', '.xlsm', '.xltx', '.xltm'].includes(ext)
    )
      fail()
  } else if (a.kind === 'pdf') {
    if (
      ext !== '.pdf' ||
      !integer(a.startPage, 1) ||
      !integer(a.endPage, a.startPage) ||
      !integer(a.start) ||
      !integer(a.end) ||
      (a.startPage === a.endPage && a.end <= a.start) ||
      !node.selectedText.trim()
    )
      fail()
  } else if (a.kind === 'ppt') {
    if (
      ext !== '.pptx' ||
      typeof a.slideId !== 'string' ||
      !a.slideId ||
      !integer(a.page, 1) ||
      !['element', 'slide'].includes(a.mode) ||
      typeof a.revision !== 'string' ||
      !a.revision ||
      (a.mode !== 'slide' &&
        (typeof a.elementId !== 'string' || !a.elementId.startsWith(a.slideId + '#')))
    )
      fail()
  } else if (a.kind === 'excel') {
    if (
      !['.xlsx', '.xlsm', '.xltx', '.xltm'].includes(ext) ||
      typeof a.sheetId !== 'string' ||
      !a.sheetId ||
      typeof a.sheetName !== 'string' ||
      !a.sheetName ||
      typeof a.range !== 'string' ||
      !integer(a.startRow) ||
      !integer(a.endRow, a.startRow) ||
      !integer(a.startColumn) ||
      !integer(a.endColumn, a.startColumn) ||
      a.endRow >= 1_048_576 ||
      a.endColumn >= 16_384 ||
      (a.endRow - a.startRow + 1) * (a.endColumn - a.startColumn + 1) > MAX_EXCEL_SELECTION_CELLS
    )
      fail()
    const column = (index: number): string => {
      let out = ''
      for (let n = index + 1; n; n = Math.floor((n - 1) / 26))
        out = String.fromCharCode(65 + ((n - 1) % 26)) + out
      return out
    }
    const start = `${column(a.startColumn)}${a.startRow + 1}`,
      end = `${column(a.endColumn)}${a.endRow + 1}`
    if (a.range !== (start === end ? start : `${start}:${end}`)) fail()
  } else fail()
}

const compactText = (text: string) => text.replace(/\s+/gu, '')
/** Match rendered selections against the saved package, before creating a chat run. */
async function wordSelections(bytes: Buffer) {
  const bundle = await loadDocxBundle(bytes)
  const { content, paragraphNodes } = await import('../documentEngines/word/text')
  const paragraphs = paragraphNodes(bundle.stories[0].root).map((p) => content(p).text)
  const stories = bundle.stories.map(({ root }) =>
    compactText(
      Array.from(
        root.getElementsByTagNameNS(
          'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
          't'
        )
      )
        .filter((t) => {
          for (let n = t.parentNode; n && n !== root; n = n.parentNode)
            if (['del', 'moveFrom', 'txbxContent'].includes((n as Element).localName)) return false
          return true
        })
        .map((t) => t.textContent)
        .join('')
    )
  )
  return (node: DocumentSelectionNode) => {
    const location = verifySavedDocxSelection(node, stories)
    if (!location || location.story !== 0) return
    let offset = location.offset
    for (const [index, text] of paragraphs.entries()) {
      const length = compactText(text).length
      if (offset >= length) {
        offset -= length
        continue
      }
      // The range and the compact story both count UTF-16 code units.
      const start = [...text.matchAll(/\S/g)][offset]?.index
      if (start === undefined || !text.startsWith(node.selectedText, start)) return
      return 'p' + (index + 1) + '@' + start + '-' + (start + node.selectedText.length)
    }
    return undefined
  }
}

export function verifySavedDocxSelection(node: DocumentSelectionNode, stories: string[]) {
  const quote = compactText(node.selectedText)
  const before = compactText(node.contextBefore),
    after = compactText(node.contextAfter)
  let count = 0,
    matches = 0
  let only: { story: number; offset: number } | undefined
  let exact: typeof only
  for (const [index, story] of stories.entries()) {
    for (let at = story.indexOf(quote); at >= 0; at = story.indexOf(quote, at + 1)) {
      count++
      only = { story: index, offset: at }
      if (story.slice(0, at).endsWith(before) && story.slice(at + quote.length).startsWith(after)) {
        matches++
        exact = only
      }
    }
  }
  if (count !== 1 && matches !== 1) throw new Error('Word 选区已变化或无法唯一定位，请重新选择原文')
  return count === 1 ? only : exact
}
type Locator = (node: DocumentSelectionNode) => string | undefined
async function workbookSelections(bytes: Buffer): Promise<Locator> {
  const { loadWorkbook } = await import('@office-kit/xlsx/io')
  const { fromBuffer } = await import('@office-kit/xlsx/node')
  const { getCell } = await import('@office-kit/xlsx/worksheet')
  const { isFormulaValue, cellValueAsPrimitive } = await import('@office-kit/xlsx/cell')
  const book = await loadWorkbook(fromBuffer(bytes))
  return (node) => {
    const a = node.anchor
    if (a?.kind !== 'excel') return
    const i = book.sheets.findIndex(
      (item) => item.kind === 'worksheet' && item.sheet.title === a.sheetName
    )
    const entry = book.sheets[i]
    if (entry?.kind !== 'worksheet') return
    const { cells, merges } = JSON.parse(node.selectedText) as {
      cells: { value: string | number | boolean | null; formula: string | null }[][]
      merges: { startRow: number; endRow: number; startColumn: number; endColumn: number }[]
    }
    const merged = entry.sheet.mergedCells.filter(
      (m) =>
        m.minRow <= a.endRow + 1 &&
        m.maxRow > a.startRow &&
        m.minCol <= a.endColumn + 1 &&
        m.maxCol > a.startColumn
    )
    if (
      !Array.isArray(merges) ||
      merged.length !== merges.length ||
      merged.some(
        (m) =>
          !merges.some(
            (s) =>
              m.minRow === s.startRow + 1 &&
              m.maxRow === s.endRow + 1 &&
              m.minCol === s.startColumn + 1 &&
              m.maxCol === s.endColumn + 1
          )
      )
    )
      return
    for (let r = a.startRow; r <= a.endRow; r++)
      for (let c = a.startColumn; c <= a.endColumn; c++) {
        const selected = cells[r - a.startRow]?.[c - a.startColumn]
        if (!selected) return
        const value = getCell(entry.sheet, r + 1, c + 1)?.value
        if (value && isFormulaValue(value)) {
          if (selected.formula !== '=' + value.formula) return
        } else if (
          selected.formula ||
          selected.value !== (value == null ? null : cellValueAsPrimitive(value))
        )
          return
      }
    return 's' + (i + 1) + '@' + a.range
  }
}
async function slides(bytes: Buffer, version: string): Promise<Locator> {
  const ppt = await import('@office-kit/pptx')
  const pages = ppt.getSlides(await ppt.loadPresentation(bytes))
  return (node) => {
    const a = node.anchor
    if (a?.kind !== 'ppt' || a.revision !== version) return
    const slide = pages[a.page - 1]
    if (!slide || ppt.getSlidePartName(slide) !== a.slideId) return
    if (a.mode === 'slide') return a.slideId
    const hits = ppt
      .getSlideShapes(slide)
      .filter((shape) => a.slideId + '#' + ppt.getShapeId(shape) === a.elementId)
    return hits.length === 1 ? a.elementId : undefined
  }
}
async function pdfSelections(bytes: Buffer): Promise<Locator> {
  const { PDFDocument } = await import('mupdf')
  const { findInstructions } = await import('../documentEngines/pdf/source')
  return (node) => {
    const a = node.anchor
    if (a?.kind !== 'pdf' || a.startPage !== a.endPage) return
    const doc = new PDFDocument(bytes)
    try {
      const i = a.startPage - 1
      const page = doc.loadPage(i)
      const text = page.toStructuredText('').asText()
      const first = text.indexOf(node.selectedText)
      if (first < 0 || first !== text.lastIndexOf(node.selectedText)) return
      const hits = findInstructions(page.getObject(), node.selectedText)
      if (hits.length !== 1) return
      const hit = hits[0]
      return (
        'p' + a.startPage + '@' + [hit.stream, hit.start, hit.offset, hit.codes.length].join('-')
      )
    } finally {
      doc.destroy()
    }
  }
}

export async function prepareSelections(target: string): Promise<Locator> {
  const extension = path.extname(target).toLowerCase()
  // Read each file once per message. The selector and its version must reflect
  // the very same bytes, even if an editor saves a new version during submission.
  try {
    const bytes = await fs.readFile(target)
    const version = createHash('sha256').update(bytes).digest('hex')
    const binding = new FileBinding(extension, { target, version })
    const locate =
      extension === '.docx'
        ? await wordSelections(bytes)
        : extension === '.pptx'
          ? await slides(bytes, version)
          : extension === '.pdf'
            ? await pdfSelections(bytes)
            : await workbookSelections(bytes)
    return (node) => {
      try {
        const id = locate(node)
        return id ? binding.ref(id) : undefined
      } catch (error) {
        if (extension === '.docx') throw error
        return undefined
      }
    }
  } catch (error) {
    if (extension === '.docx') throw error
    return () => undefined
  }
}
