import { acceptPreviewMerge } from '../../../../../shared/excelPreview'
import { isDeepStrictEqual } from 'node:util'
import { writeReviewIndex } from '../reviewNavigationIndex'
import type { ReviewRegion } from '../../../../../shared/fileReview'
import type { FileChangeIdentity } from '../FileChangeSession'
import type { AxisEdit } from '../../../documentEngines/excel/axes'
import fs from 'node:fs/promises'
import path from 'node:path'
import { loadWorkbook, workbookToBytes } from '@office-kit/xlsx/io'
import { fromBuffer } from '@office-kit/xlsx/node'
import { addWorksheet, createWorkbook, type Workbook } from '@office-kit/xlsx/workbook'
import {
  ensureCell,
  getCell,
  getMergedRangeAt,
  mergeCells,
  setSheetTabColor,
  type Worksheet
} from '@office-kit/xlsx/worksheet'
import { cellValueAsPrimitive, isFormulaValue, type Cell } from '@office-kit/xlsx/cell'
import {
  cloneCellStyle,
  getCellFont,
  getCellAlignment,
  getCellBorder,
  getCellFill,
  getCellNumberFormat,
  getCellProtection,
  setCellBorderAll
} from '@office-kit/xlsx/styles'
import { boundariesToRangeString, tupleToCoordinate, rangeBoundaries } from '@office-kit/xlsx/utils'
import { listChartsOnSheet, listImagesOnSheet } from '@office-kit/xlsx/drawing'
import { recalculateWorkbook } from '../../../documentEngines/excel/recalculate'

const GREEN = 'FF22A06B'
const RED = 'FFD14343'
type CellChange = {
  sheetName: string
  address: string
  kind: 'added' | 'deleted' | 'modified'
  target: ReviewRegion['target']
}

// Calculate each snapshot in its own coordinate space. Deleted rows are
// inserted only into the display workbook, never into a calculation graph.
async function readSnapshot(bytes: Buffer) {
  const book = await loadWorkbook(fromBuffer(bytes))
  await recalculateWorkbook(book, () => true)
  return book
}
function reviewCellValue(sheet: Worksheet, row: number, col: number, date1904: boolean) {
  const merged = getMergedRangeAt(sheet, row, col)
  const cell = getCell(sheet, merged?.minRow ?? row, merged?.minCol ?? col)
  if (!cell) return ''
  if (isFormulaValue(cell.value)) return cell.value.formula
  const v = cellValueAsPrimitive(cell.value)
  return v instanceof Date
    ? String(25569 + v.getTime() / 86400000 - (date1904 ? 1462 : 0))
    : String(v ?? '')
}

function sheetBounds(sheet?: Worksheet) {
  const rows = new Set<number>(),
    columns = new Set<number>()
  let height = sheet ? 1 : 0,
    width = height
  for (const [r, row] of sheet?.rows ?? []) {
    rows.add(r)
    height = Math.max(height, r)
    for (const col of row.keys()) width = Math.max(width, col)
  }
  for (const row of sheet?.rowDimensions.keys() ?? []) {
    height = Math.max(height, row)
    rows.add(row)
  }
  for (const [col, dim] of sheet?.columnDimensions ?? []) {
    width = Math.max(width, dim.max)
    columns.add(col)
  }
  const merges = sheet?.mergedCells ?? []
  for (const m of merges) {
    height = Math.max(height, m.maxRow)
    width = Math.max(width, m.maxCol)
  }
  return { rows, columns, height, width, merges }
}
type AxisPair = { before?: number; after?: number; target?: number }
// Each piece represents a contiguous run of unchanged coordinates, or
// inserted space with no origin. Work is proportional to the edit history,
// even if the only occupied rows are 1 and 1,048,576.
function alignAxis(beforeSize: number, afterSize: number, edits: AxisEdit[] = []) {
  type Piece = { length: number; before?: number }
  const pieces: Piece[] = [{ before: 1, length: beforeSize }]
  function split(offset: number) {
    for (const [i, p] of pieces.entries()) {
      if (!offset) return i
      if (offset < p.length) {
        pieces.splice(
          i,
          1,
          { ...p, length: offset },
          { length: p.length - offset, before: p.before && p.before + offset }
        )
        return i + 1
      }
      offset -= p.length
    }
    return pieces.length
  }
  for (const { at, count } of edits) {
    const i = split(at - 1)
    if (count > 0) pieces.splice(i, 0, { length: count })
    else pieces.splice(i, split(at - 1 - count) - i)
  }
  type Segment = { start: number; length: number; after?: number; before?: number; target?: number }
  const segments: Segment[] = []
  let start = 1,
    before = 1,
    after = 1
  function append(n: number, old: boolean, next: boolean) {
    if (n <= 0) return
    segments.push({
      start,
      length: n,
      before: old ? before : undefined,
      after: next ? after : undefined,
      target: Math.min(after, afterSize) || undefined
    })
    start += n
    if (old) before += n
    if (next) after += n
  }
  for (const piece of pieces) {
    if (after > afterSize) break
    if (piece.before) append(piece.before - before, true, false)
    append(Math.min(piece.length, afterSize - after + 1), !!piece.before, true)
  }
  append(afterSize - after + 1, false, true)
  append(beforeSize - before + 1, true, false)
  function at(index: number): AxisPair {
    const part = segments.find((p) => index >= p.start && index < p.start + p.length)
    if (!part) return {}
    const offset = index - part.start
    const after = part.after && part.after + offset
    return { before: part.before && part.before + offset, after, target: after ?? part.target }
  }
  function position(side: 'before' | 'after', value: number) {
    for (const part of segments) {
      const base = part[side]
      if (base && value >= base && value < base + part.length) return part.start + value - base
    }
    throw Error('INVALID_REVIEW_COORDINATE')
  }
  function indices(old: Iterable<number>, next: Iterable<number>) {
    const result = new Set<number>()
    for (const i of old) result.add(position('before', i))
    for (const i of next) result.add(position('after', i))
    return [...result].sort((a, b) => a - b)
  }
  return { at, position, indices, length: start - 1 }
}
const legalDeletedName = (name: string, used: Set<string>): string => {
  let index = 1,
    output = ''
  do {
    const suffix = index === 1 ? '（已删除）' : `（已删除${index}）`
    output = name.slice(0, 31 - suffix.length) + suffix
    index++
  } while (used.has(output.toLowerCase()))
  used.add(output.toLowerCase())
  return output
}

function metadata(sheet: Worksheet) {
  const {
    title,
    autoFilter,
    views,
    conditionalFormatting,
    dataValidations,
    hyperlinks,
    legacyComments,
    threadedComments,
    tables
  } = sheet
  return {
    title,
    autoFilter,
    views,
    conditionalFormatting,
    dataValidations,
    hyperlinks,
    legacyComments,
    threadedComments,
    tables,
    charts: listChartsOnSheet(sheet).length,
    // Package paths and relationship IDs may change without a visual change.
    images: listImagesOnSheet(sheet).map(({ anchor, content }) => ({
      anchor,
      bytes: content.kind === 'picture' ? content.picture.image?.bytes : undefined
    }))
  }
}
function style(book: Workbook, c: Cell) {
  return [
    getCellFont(book, c),
    getCellNumberFormat(book, c),
    getCellFill(book, c),
    getCellBorder(book, c),
    getCellAlignment(book, c),
    getCellProtection(book, c)
  ]
}
function comparable(cell: Cell) {
  if (isFormulaValue(cell.value)) return { formula: cell.value.formula }
  return cell.value
}

function sheets(book: Workbook | null, deleted?: Set<number>) {
  const entries = book?.sheets.filter((entry) => entry.kind === 'worksheet') ?? []
  // A new sheet may reuse an ID vacated earlier in this run.
  return new Map(
    entries.map((entry) => [
      deleted?.has(entry.sheetId) ? `deleted-${entry.sheetId}` : entry.sheetId,
      entry
    ])
  )
}
async function buildDiffWorkbook(input: {
  before: Workbook | null
  after: Workbook
  identity?: Extract<FileChangeIdentity, { kind: 'excel' }>
}) {
  const { before, after } = input
  const review = createWorkbook()
  review.date1904 = after.date1904
  if (after.themeXml) review.themeXml = after.themeXml
  const changes: CellChange[] = []
  const past = sheets(before, new Set(input.identity?.deletedSheetIds)),
    present = sheets(after)
  const names = new Set([...present.values()].map((s) => s.sheet.title.toLowerCase()))
  const original = [...past.keys()]
  const ids = [...present.keys()]
  // Only relative order among surviving sheets can indicate a move.
  const oldOrder = original.filter((id) => present.has(id))
  const newOrder = ids.filter((id) => past.has(id))
  // Reordering remains revertible, but it does not change any cell.
  const reordered = newOrder.some((id, index) => id !== oldOrder[index])
  // Keep the final sheet order and put deletions back into their original slots.
  for (const [index, id] of original.entries()) {
    if (!present.has(id)) ids.splice(index, 0, id)
  }
  const sameStyles = new Map<string, boolean>()
  const copiedStyles = new Map<string, number>()
  for (const id of ids) {
    const old = past.get(id),
      next = present.get(id)
    const a = old?.sheet,
      b = next?.sheet
    const source = b ?? a!
    const view = addWorksheet(review, b?.title ?? legalDeletedName(source.title, names))
    view.defaultColumnWidth = source.defaultColumnWidth
    view.defaultRowHeight = source.defaultRowHeight
    view.views = structuredClone(source.views)
    const left = sheetBounds(a),
      right = sheetBounds(b)
    const edits = a && b ? (input.identity?.axes.filter((edit) => edit.sheet === id) ?? []) : []
    const rows = alignAxis(
      left.height,
      right.height,
      edits.filter((edit) => edit.axis === 'row')
    )
    const cols = alignAxis(
      left.width,
      right.width,
      edits.filter((edit) => edit.axis === 'column')
    )
    const marks = new Map<string, { row: number; col: number; kind: CellChange['kind'] }>()
    const mark = (row: number, col: number, kind: CellChange['kind']) => {
      const key = tupleToCoordinate(col, row)
      if (!marks.has(key)) marks.set(key, { row, col, kind })
    }
    for (const c of cols.indices(left.columns, right.columns)) {
      const pair = cols.at(c)
      const orig = a?.columnDimensions.get(pair.before ?? 0),
        now = b?.columnDimensions.get(pair.after ?? 0)
      const dim = now ?? orig!
      const end = cols.position(now ? 'after' : 'before', dim.max)
      view.columnDimensions.set(c, { ...dim, min: c, max: end })
      const settings = (d: typeof dim | undefined) => [d?.width, !!d?.hidden, d?.outlineLevel ?? 0]
      if (!isDeepStrictEqual(settings(orig), settings(now)))
        mark(1, c, now ? 'modified' : 'deleted')
    }
    for (const r of rows.indices(left.rows, right.rows)) {
      const rr = rows.at(r)
      const rowA = a?.rows.get(rr.before ?? 0),
        rowB = b?.rows.get(rr.after ?? 0)
      for (const c of cols.indices(rowA?.keys() ?? [], rowB?.keys() ?? [])) {
        const cc = cols.at(c)
        const prev = rowA?.get(cc.before ?? 0),
          curr = rowB?.get(cc.after ?? 0)
        if (!prev && !curr) continue
        const deleted =
          !!prev &&
          (!curr ||
            (prev.value != null && prev.value !== '' && (curr.value == null || curr.value === '')))
        const src = deleted ? prev : curr!
        const book = deleted ? before! : after
        const out = ensureCell(view, r, c)
        out.value = structuredClone(src.value)
        const key = (deleted ? 'a' : 'b') + src.styleId
        const existing = copiedStyles.get(key)
        if (existing === undefined) copiedStyles.set(key, cloneCellStyle(book, src, review, out))
        else out.styleId = existing
        if (!prev) mark(r, c, 'added')
        else if (deleted) mark(r, c, 'deleted')
        else if (curr) {
          const pair = prev.styleId + ':' + curr.styleId
          if (!sameStyles.has(pair))
            sameStyles.set(pair, isDeepStrictEqual(style(before!, prev), style(after, curr)))
          if (!sameStyles.get(pair) || !isDeepStrictEqual(comparable(prev), comparable(curr)))
            mark(r, c, 'modified')
        }
      }
      const dimA = a?.rowDimensions.get(rr.before ?? 0),
        dimB = b?.rowDimensions.get(rr.after ?? 0)
      const dim = dimB ?? dimA
      if (dim) view.rowDimensions.set(r, { ...dim })
      if (
        dimA?.height !== dimB?.height ||
        !!dimA?.hidden !== !!dimB?.hidden ||
        (dimA?.outlineLevel ?? 0) !== (dimB?.outlineLevel ?? 0)
      )
        mark(r, 1, dimB ? 'modified' : 'deleted')
    }

    function aligned(side: 'before' | 'after', ranges: Worksheet['mergedCells']) {
      return new Set(
        ranges.map((box) =>
          boundariesToRangeString({
            minRow: rows.position(side, box.minRow),
            maxRow: rows.position(side, box.maxRow),
            minCol: cols.position(side, box.minCol),
            maxCol: cols.position(side, box.maxCol)
          })
        )
      )
    }
    const oldMerges = aligned('before', left.merges),
      newMerges = aligned('after', right.merges)
    const keep = acceptPreviewMerge()
    for (const address of new Set([...oldMerges, ...newMerges])) {
      if (!oldMerges.has(address) || !newMerges.has(address)) {
        const { minRow, minCol } = rangeBoundaries(address)
        mark(minRow, minCol, newMerges.has(address) ? 'modified' : 'deleted')
      }
      if ((newMerges.has(address) || !b) && keep(address)) mergeCells(view, address)
    }

    // Sheet-level operations can modify no cells, e.g. renaming a sheet or
    // adding a chart. Anchor these changes on the affected sheet.
    if (!a || !b) {
      if (!marks.size) mark(1, 1, b ? 'added' : 'deleted')
    } else if (
      old.state !== next.state ||
      !isDeepStrictEqual(metadata(a), metadata(b)) ||
      (id === after.sheets[0]?.sheetId &&
        !isDeepStrictEqual(before?.definedNames, after.definedNames))
    )
      mark(1, 1, 'modified')
    if (marks.size) setSheetTabColor(view, b ? GREEN : RED)
    for (const [address, { row, col, kind }] of marks) {
      setCellBorderAll(review, ensureCell(view, row, col), {
        style: 'medium',
        color: kind === 'deleted' ? RED : GREEN
      })
      const rr = rows.at(row),
        cc = cols.at(col)
      let target: ReviewRegion['target'] = null
      if (b && rr.target && cc.target) {
        const r = rr.target,
          c = cc.target
        const merged = getMergedRangeAt(b, r, c)
        const anchors = [
          ...[1, 2, 3, c - 1, c + 1].map((column) => ({ row: r, column })),
          ...[1, 2, 3, r - 1, r + 1].map((row) => ({ row, column: c }))
        ]
        target = {
          kind: 'excel',
          sheet: b.title,
          address: merged ? boundariesToRangeString(merged) : tupleToCoordinate(c, r),
          value: reviewCellValue(b, r, c, after.date1904),
          container: !rr.after || !cc.after,
          anchors: anchors
            .filter(
              (p, i, all) =>
                p.row > 0 &&
                p.row <= 1048576 &&
                p.column > 0 &&
                p.column <= 16384 &&
                (p.row !== r || p.column !== c) &&
                all.findIndex((x) => p.row === x.row && p.column === x.column) === i
            )
            .map((p) => ({
              row: p.row - r,
              column: p.column - c,
              value: reviewCellValue(b, p.row, p.column, after.date1904)
            }))
            .filter((p) => !!p.value)
        }
      }
      changes.push({ sheetName: view.title, address, kind, target })
    }
  }
  return { bytes: Buffer.from(await workbookToBytes(review)), changes, reordered }
}

export const materializeExcelReview = async (input: {
  before?: Buffer
  after: Buffer
  identity?: Extract<FileChangeIdentity, { kind: 'excel' }>
  reviewDir: string
}) => {
  const before = input.before ? await readSnapshot(input.before) : null
  const after = await readSnapshot(input.after)
  const result = await buildDiffWorkbook({
    before,
    after,
    identity: input.identity
  })
  const previewPath = path.join(input.reviewDir, 'review.xlsx')
  await fs.writeFile(previewPath, result.bytes)
  await writeReviewIndex(
    input.reviewDir,
    input.after,
    result.changes.map((c, i) => ({
      id: `excel-${i + 1}`,
      surface: c.sheetName,
      key: c.address,
      target: c.target
    }))
  )
  const changeCount = result.changes.length + Number(result.reordered)
  return {
    changed: changeCount > 0,
    previewPath,
    changeCount,
    insertCount: result.changes.filter((change) => change.kind !== 'deleted').length,
    deleteCount: result.changes.filter((change) => change.kind === 'deleted').length
  }
}
