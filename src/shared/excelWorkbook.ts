import type ExcelJS from 'exceljs'
import {
  BooleanNumber,
  BorderStyleTypes,
  CellValueType,
  HorizontalAlign,
  LocaleType,
  VerticalAlign,
  WrapStrategy,
  type ICellData,
  type IStyleData,
  type IWorkbookData,
  type IWorksheetData
} from '@univerjs/core'
export const excelColor = (input?: Partial<ExcelJS.Color>): { rgb: string } | undefined => {
  const argb = input?.argb
  if (!argb) return undefined
  return { rgb: `#${argb.slice(-6)}` }
}

export const excelSheetId = (sheet: ExcelJS.Worksheet): string => `sheet-${String(sheet.id)}`

/** ExcelJS's value getter omits falsy formula results; its result getter preserves them. */
export const excelCellValue = (cell: ExcelJS.Cell): ExcelJS.CellValue => {
  const value = cell.value
  return value && typeof value === 'object' && ('formula' in value || 'sharedFormula' in value)
    ? { ...value, result: cell.result }
    : value
}

const borderStyle = (
  side?: Partial<ExcelJS.Border>
): { s: BorderStyleTypes; cl: { rgb: string } } | undefined => {
  if (!side?.style) return undefined
  const styles: Partial<Record<ExcelJS.BorderStyle, BorderStyleTypes>> = {
    thin: BorderStyleTypes.THIN,
    medium: BorderStyleTypes.MEDIUM,
    thick: BorderStyleTypes.THICK,
    double: BorderStyleTypes.DOUBLE,
    dotted: BorderStyleTypes.DOTTED,
    dashed: BorderStyleTypes.DASHED,
    dashDot: BorderStyleTypes.DASH_DOT,
    dashDotDot: BorderStyleTypes.DASH_DOT_DOT,
    hair: BorderStyleTypes.HAIR
  }
  return {
    s: styles[side.style] || BorderStyleTypes.THIN,
    cl: excelColor(side.color) || { rgb: '#D9D9D9' }
  }
}

const cellStyle = (cell: ExcelJS.Cell): IStyleData => ({
  ff: cell.font?.name || undefined,
  fs: cell.font?.size,
  bl: cell.font?.bold ? BooleanNumber.TRUE : BooleanNumber.FALSE,
  it: cell.font?.italic ? BooleanNumber.TRUE : BooleanNumber.FALSE,
  ul: { s: cell.font?.underline ? BooleanNumber.TRUE : BooleanNumber.FALSE },
  st: { s: cell.font?.strike ? BooleanNumber.TRUE : BooleanNumber.FALSE },
  tr: { a: typeof cell.alignment?.textRotation === 'number' ? cell.alignment.textRotation : 0 },
  cl: excelColor(cell.font?.color),
  bg:
    cell.fill?.type === 'pattern' && cell.fill.fgColor ? excelColor(cell.fill.fgColor) : undefined,
  n: cell.numFmt && cell.numFmt !== 'General' ? { pattern: cell.numFmt } : undefined,
  ht:
    cell.alignment?.horizontal === 'center'
      ? HorizontalAlign.CENTER
      : cell.alignment?.horizontal === 'right'
        ? HorizontalAlign.RIGHT
        : cell.alignment?.horizontal === 'left'
          ? HorizontalAlign.LEFT
          : undefined,
  vt:
    cell.alignment?.vertical === 'middle'
      ? VerticalAlign.MIDDLE
      : cell.alignment?.vertical === 'bottom'
        ? VerticalAlign.BOTTOM
        : cell.alignment?.vertical === 'top'
          ? VerticalAlign.TOP
          : undefined,
  tb: cell.alignment?.wrapText ? WrapStrategy.WRAP : undefined,
  bd: {
    t: borderStyle(cell.border?.top),
    r: borderStyle(cell.border?.right),
    b: borderStyle(cell.border?.bottom),
    l: borderStyle(cell.border?.left)
  }
})

const cellData = (cell: ExcelJS.Cell, date1904: boolean): ICellData => {
  const mergedSlave = cell.isMerged && cell.master.address !== cell.address
  const formula = mergedSlave ? undefined : cell.formula || undefined
  const valueWithResult = excelCellValue(cell)
  const rawValue = mergedSlave
    ? null
    : formula &&
        valueWithResult &&
        typeof valueWithResult === 'object' &&
        'result' in valueWithResult
      ? valueWithResult.result
      : valueWithResult
  const value =
    rawValue instanceof Date
      ? rawValue.getTime() / 86_400_000 + (date1904 ? 24_107 : 25_569)
      : typeof rawValue === 'string' ||
          typeof rawValue === 'number' ||
          typeof rawValue === 'boolean'
        ? rawValue
        : rawValue == null
          ? undefined
          : cell.text
  return {
    v: value,
    f: formula ? `=${formula}` : undefined,
    t:
      typeof value === 'number'
        ? CellValueType.NUMBER
        : typeof value === 'boolean'
          ? CellValueType.BOOLEAN
          : CellValueType.STRING,
    s: cellStyle(cell)
  }
}

// includeEmpty materializes every gap up to the last formatted cell. ExcelJS's
// stored row models include blank cells with styles without expanding those gaps.
export function* excelStoredRows(sheet: ExcelJS.Worksheet, model = sheet.model) {
  for (const stored of (model as ExcelJS.WorksheetModel & { rows: ExcelJS.RowModel[] }).rows) {
    const row = sheet.findRow(stored.number)
    if (!row) continue
    const cells = stored.cells.map((cell) => sheet.getCell(String(cell.address)))
    yield { row, cells }
  }
}

export const toExcelWorkbookData = (
  workbook: ExcelJS.Workbook,
  name: string,
  date1904 = Boolean(workbook.properties.date1904)
): IWorkbookData => {
  const sheets: Record<string, Partial<IWorksheetData>> = {}
  const sheetOrder: string[] = []
  workbook.eachSheet((sheet) => {
    const id = excelSheetId(sheet)
    sheetOrder.push(id)
    const cells: Record<number, Record<number, ICellData>> = {}
    const rowData: Record<number, { h?: number; hd?: BooleanNumber }> = {}
    const model = sheet.model
    for (const { row, cells: stored } of excelStoredRows(sheet, model)) {
      const rowNumber = row.number
      for (const cell of stored) {
        ;(cells[rowNumber - 1] ||= {})[Number(cell.col) - 1] = cellData(cell, date1904)
      }
      if (row.height || row.hidden)
        rowData[rowNumber - 1] = {
          h: row.height ? Math.round(row.height * 1.333) : undefined,
          hd: row.hidden ? BooleanNumber.TRUE : BooleanNumber.FALSE
        }
    }
    const columns = sheet.columns || []
    const layoutColumnCount = Math.max(sheet.columnCount, columns.length, 1)
    const columnData: Record<number, { w?: number; hd?: BooleanNumber }> = {}
    for (let index = 1; index <= layoutColumnCount; index += 1) {
      const width = sheet.getColumn(index).width
      const hidden = sheet.getColumn(index).hidden
      if (width || hidden)
        columnData[index - 1] = {
          w: width ? Math.round(width * 7) : undefined,
          hd: hidden ? BooleanNumber.TRUE : BooleanNumber.FALSE
        }
    }
    const mergeData = (model.merges || []).map((range) => {
      const parsed = sheet.getCell(range.split(':')[0])
      const end = sheet.getCell(range.split(':')[1] || range.split(':')[0])
      return {
        startRow: Number(parsed.row) - 1,
        startColumn: Number(parsed.col) - 1,
        endRow: Number(end.row) - 1,
        endColumn: Number(end.col) - 1
      }
    })
    const frozen = (sheet.views || []).find((view) => view.state === 'frozen')
    const xSplit = frozen?.state === 'frozen' ? frozen.xSplit || 0 : 0
    const ySplit = frozen?.state === 'frozen' ? frozen.ySplit || 0 : 0
    sheets[id] = {
      id,
      freeze:
        xSplit || ySplit ? { xSplit, ySplit, startRow: ySplit, startColumn: xSplit } : undefined,
      name: sheet.name,
      tabColor: excelColor(sheet.properties.tabColor)?.rgb || '',
      hidden: sheet.state === 'visible' ? BooleanNumber.FALSE : BooleanNumber.TRUE,
      rowCount: Math.max(100, sheet.rowCount + 20),
      columnCount: Math.max(26, layoutColumnCount + 10),
      cellData: cells,
      rowData,
      columnData,
      mergeData,
      showGridlines: BooleanNumber.TRUE,
      rightToLeft: BooleanNumber.FALSE
    }
  })
  if (sheetOrder.length === 0) throw new Error('工作簿没有可预览的工作表')
  return {
    id: `xlsx-${Date.now().toString(36)}`,
    name,
    appVersion: '1.0.0',
    locale: LocaleType.ZH_CN,
    styles: {},
    sheetOrder,
    sheets
  }
}

export const hasExcelFormulas = (data: IWorkbookData): boolean =>
  Object.values(data.sheets).some((sheet) =>
    Object.values(sheet.cellData || {}).some((row) =>
      Object.values<ICellData>(row).some((cell) => Boolean(cell?.f))
    )
  )
