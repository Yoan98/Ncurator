import type { ICellData, IWorkbookData } from '@univerjs/core'
import { isFormulaValue, cellValueAsPrimitive, type Cell } from '@office-kit/xlsx/cell'
import type { Workbook } from '@office-kit/xlsx/workbook'
import { rangeBoundaries, columnLetterFromIndex, parseSheetRange } from '@office-kit/xlsx/utils'
import { isCellImage } from './objects'
import { quoted } from './structure'
import { DocumentError } from '../runtime/file'

// Expand only unambiguous range names and whole table columns in the temporary
// calculation model. Preserve the author's original structured formulas on disk.
function calculationReferences(book: Workbook) {
  const lookup = new Map<string, string>()
  for (const name of book.definedNames) {
    if (name.scope !== undefined || name.hidden) continue
    try {
      const { sheet, range } = parseSheetRange(name.value)
      if (book.sheets.some((s) => s.sheet.title === sheet))
        lookup.set(name.name.toLowerCase(), quoted(sheet) + range)
    } catch {
      continue
    }
  }
  for (const item of book.sheets) {
    if (item.kind !== 'worksheet') continue
    for (const table of item.sheet.tables) {
      const b = rangeBoundaries(table.ref)
      const top = b.minRow + (table.headerRowCount ?? 1),
        bottom = b.maxRow - (table.totalsRowCount ?? 0)
      if (bottom < top) continue
      for (const [i, col] of table.columns.entries()) {
        const letter = '$' + columnLetterFromIndex(b.minCol + i)
        const ref = quoted(item.sheet.title) + letter + '$' + top + ':' + letter + '$' + bottom
        lookup.set((table.displayName + '[' + col.name + ']').toLowerCase(), ref)
      }
    }
  }
  return (formula: string) =>
    lookup.size
      ? formula.replace(
          /"(?:[^"]|"")*"|'(?:[^']|'')*'!|[\p{L}_\\][\p{L}\d_.\\]*(?:\[[^\]]+\])?/gu,
          (token, at: number) => {
            if (
              formula[at + token.length] === '!' ||
              formula[at + token.length] === '(' ||
              formula[at - 1] === '!'
            )
              return token
            return lookup.get(token.toLowerCase()) ?? token
          }
        )
      : formula
}

export async function recalculateWorkbook(book: Workbook, current: () => boolean) {
  const formulas: { id: string; cell: Cell }[] = []
  for (const entry of book.sheets) {
    if (entry.kind !== 'worksheet') continue
    for (const row of entry.sheet.rows.values())
      for (const cell of row.values())
        if (isFormulaValue(cell.value)) formulas.push({ id: 's' + entry.sheetId, cell })
  }
  if (!formulas.length) return

  const { CellValueType, LocaleType } = await import('@univerjs/core/lib/cjs/index.js').then(
    (mod) => mod.default
  )
  const { calculate } = await import('./calculate')
  const expand = calculationReferences(book)
  const data: IWorkbookData = {
    id: 'document',
    name: 'Workbook',
    appVersion: '1.0',
    locale: LocaleType.ZH_CN,
    styles: {},
    sheetOrder: [],
    sheets: {}
  }
  for (const entry of book.sheets) {
    if (entry.kind !== 'worksheet') continue
    const id = 's' + entry.sheetId
    const cells: Record<number, Record<number, ICellData>> = {}
    let rowCount = 1,
      columnCount = 1
    for (const row of entry.sheet.rows.values()) {
      for (const cell of row.values()) {
        rowCount = Math.max(rowCount, cell.row)
        columnCount = Math.max(columnCount, cell.col)
        const line = (cells[cell.row - 1] ??= {})
        if (isFormulaValue(cell.value)) {
          line[cell.col - 1] = { f: '=' + expand(cell.value.formula) }
          continue
        }
        const value = cellValueAsPrimitive(cell.value)
        const v =
          value instanceof Date
            ? value.getTime() / 86400000 + 25569 - (book.date1904 ? 1462 : 0)
            : value
        line[cell.col - 1] = {
          v,
          t:
            typeof v === 'boolean'
              ? CellValueType.BOOLEAN
              : typeof v === 'number'
                ? CellValueType.NUMBER
                : CellValueType.STRING
        }
      }
    }
    data.sheetOrder.push(id)
    data.sheets[id] = { id, name: entry.sheet.title, rowCount, columnCount, cellData: cells }
  }
  const snapshot = await calculate(data)
  if (!current()) throw new DocumentError('WORKBOOK_CHANGED')
  let complete = true
  for (const { id, cell } of formulas) {
    if (!isFormulaValue(cell.value)) throw new DocumentError('WORKBOOK_CHANGED')
    const original = cell.value
    if (isCellImage(original.formula)) {
      complete = false
      continue
    }
    const result = snapshot.sheets[id]?.cellData?.[cell.row - 1]?.[cell.col - 1]
    const v = result?.t === CellValueType.BOOLEAN ? Boolean(result.v) : result?.v
    const cachedValue =
      original.t === 'normal' || (original.t === 'shared' && original.formula)
        ? (v ?? undefined)
        : undefined
    const failure =
      typeof cachedValue === 'string' &&
      /^#(N\/A|VALUE!|REF!|NUM!|NAME\?|DIV\/0!|NULL!|SPILL!|CALC!)$/.test(cachedValue)
    cell.value = { ...original, cachedValue, cachedValueType: failure ? 'error' : undefined }
    if (cachedValue === undefined || failure) complete = false
  }
  if (!complete)
    book.calcProperties = { ...book.calcProperties, fullCalcOnLoad: true, calcCompleted: false }
}
