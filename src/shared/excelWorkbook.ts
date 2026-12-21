import { fromArrayBuffer, loadWorkbook } from '@office-kit/xlsx/io'
import { cellValueAsPrimitive, isFormulaValue, type Cell } from '@office-kit/xlsx/cell'
import {
  getCellFont,
  getCellBorder,
  getCellAlignment,
  getCellFill,
  getCellNumberFormat,
  type Color,
  type Side,
  type SideStyle
} from '@office-kit/xlsx/styles'
import { getFreezePanes, getMaxCol, getMaxRow } from '@office-kit/xlsx/worksheet'
import { boundariesToRangeString, coordinateToTuple } from '@office-kit/xlsx/utils'
import type { Workbook } from '@office-kit/xlsx/workbook'
import { acceptPreviewMerge, isProtectedWorkbook } from './excelPreview'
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
const excelColor = (input?: Color): { rgb: string } | undefined => {
  const argb = input?.rgb
  if (!argb) return undefined
  return { rgb: `#${argb.slice(-6)}` }
}

const borderStyle = (side?: Side): { s: BorderStyleTypes; cl: { rgb: string } } | undefined => {
  if (!side?.style || side.style === 'none') return undefined
  const styles: Partial<Record<SideStyle, BorderStyleTypes>> = {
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

function cellStyle(book: Workbook, cell: Cell): IStyleData {
  const font = getCellFont(book, cell),
    alignment = getCellAlignment(book, cell),
    border = getCellBorder(book, cell),
    fill = getCellFill(book, cell),
    numFmt = getCellNumberFormat(book, cell)
  return {
    ff: font.name || undefined,
    fs: font.size,
    bl: font.bold ? BooleanNumber.TRUE : BooleanNumber.FALSE,
    it: font.italic ? BooleanNumber.TRUE : BooleanNumber.FALSE,
    ul: {
      s: font.underline && font.underline !== 'none' ? BooleanNumber.TRUE : BooleanNumber.FALSE
    },
    st: { s: font.strike ? BooleanNumber.TRUE : BooleanNumber.FALSE },
    tr: { a: typeof alignment.textRotation === 'number' ? alignment.textRotation : 0 },
    cl: excelColor(font.color),
    bg: fill.kind === 'pattern' && fill.fgColor ? excelColor(fill.fgColor) : undefined,
    n: numFmt && numFmt !== 'General' ? { pattern: numFmt } : undefined,
    ht:
      alignment.horizontal === 'center'
        ? HorizontalAlign.CENTER
        : alignment.horizontal === 'right'
          ? HorizontalAlign.RIGHT
          : alignment.horizontal === 'left'
            ? HorizontalAlign.LEFT
            : undefined,
    vt:
      alignment.vertical === 'center'
        ? VerticalAlign.MIDDLE
        : alignment.vertical === 'bottom'
          ? VerticalAlign.BOTTOM
          : alignment.vertical === 'top'
            ? VerticalAlign.TOP
            : undefined,
    tb: alignment.wrapText ? WrapStrategy.WRAP : undefined,
    bd: {
      t: borderStyle(border.top),
      r: borderStyle(border.right),
      b: borderStyle(border.bottom),
      l: borderStyle(border.left)
    }
  }
}

function cellData(cell: Cell, date1904: boolean, style: IStyleData): ICellData {
  const formula = isFormulaValue(cell.value) ? cell.value.formula : undefined
  const raw = cellValueAsPrimitive(cell.value)
  const value =
    raw instanceof Date
      ? raw.getTime() / 86_400_000 + (date1904 ? 24_107 : 25_569)
      : (raw ?? undefined)
  return {
    v: value,
    f: formula ? `=${formula}` : undefined,
    t:
      typeof value === 'number'
        ? CellValueType.NUMBER
        : typeof value === 'boolean'
          ? CellValueType.BOOLEAN
          : CellValueType.STRING,
    s: style
  }
}

export async function loadExcelPreview(
  bytes: ArrayBuffer | Uint8Array,
  name: string
): Promise<{ data: IWorkbookData; readOnly: boolean }> {
  const workbook = await loadWorkbook(fromArrayBuffer(bytes))
  const sheets: Record<string, Partial<IWorksheetData>> = {}
  const sheetOrder: string[] = []
  const styles = new Map<number, IStyleData>()
  for (const entry of workbook.sheets) {
    if (entry.kind !== 'worksheet') continue
    const sheet = entry.sheet,
      id = 'sheet-' + entry.sheetId
    sheetOrder.push(id)
    const cells: Record<number, Record<number, ICellData>> = {}
    const rowData: Record<number, { h?: number; hd?: BooleanNumber }> = {}
    for (const row of sheet.rows.values())
      for (const cell of row.values()) {
        let style = styles.get(cell.styleId)
        if (!style) {
          style = cellStyle(workbook, cell)
          styles.set(cell.styleId, style)
        }
        ;(cells[cell.row - 1] ??= {})[cell.col - 1] = cellData(cell, workbook.date1904, style)
      }
    let rowCount = getMaxRow(sheet),
      layoutColumnCount = getMaxCol(sheet)
    for (const [index, row] of sheet.rowDimensions) {
      if (!row.height && !row.hidden) continue
      rowCount = Math.max(rowCount, index)
      rowData[index - 1] = {
        h: row.height ? Math.round(row.height * 1.333) : undefined,
        hd: row.hidden ? BooleanNumber.TRUE : BooleanNumber.FALSE
      }
    }
    const columnData: Record<number, { w?: number; hd?: BooleanNumber }> = {}
    for (const column of sheet.columnDimensions.values()) {
      if (!column.width && !column.hidden) continue
      layoutColumnCount = Math.max(layoutColumnCount, column.max)
      for (let i = column.min; i <= column.max; i++)
        columnData[i - 1] = {
          w: column.width ? Math.round(column.width * 7) : undefined,
          hd: column.hidden ? BooleanNumber.TRUE : BooleanNumber.FALSE
        }
    }
    const keep = acceptPreviewMerge()
    const mergeData = sheet.mergedCells
      .filter((range) => keep(boundariesToRangeString(range)))
      .map((range) => {
        rowCount = Math.max(rowCount, range.maxRow)
        layoutColumnCount = Math.max(layoutColumnCount, range.maxCol)
        return {
          startRow: range.minRow - 1,
          startColumn: range.minCol - 1,
          endRow: range.maxRow - 1,
          endColumn: range.maxCol - 1
        }
      })
    const freeze = coordinateToTuple(getFreezePanes(sheet) ?? 'A1')
    const xSplit = freeze.col - 1,
      ySplit = freeze.row - 1
    sheets[id] = {
      id,
      freeze:
        xSplit || ySplit ? { xSplit, ySplit, startRow: ySplit, startColumn: xSplit } : undefined,
      name: sheet.title,
      tabColor: excelColor(sheet.sheetProperties?.tabColor)?.rgb || '',
      hidden: entry.state === 'visible' ? BooleanNumber.FALSE : BooleanNumber.TRUE,
      rowCount: Math.max(100, rowCount + 20),
      columnCount: Math.max(26, layoutColumnCount + 10),
      cellData: cells,
      rowData,
      columnData,
      mergeData,
      showGridlines: BooleanNumber.TRUE,
      rightToLeft: BooleanNumber.FALSE
    }
  }
  if (sheetOrder.length === 0) throw new Error('工作簿没有可预览的工作表')
  return {
    readOnly: isProtectedWorkbook(workbook),
    data: {
      id: `xlsx-${Date.now().toString(36)}`,
      name,
      appVersion: '1.0.0',
      locale: LocaleType.ZH_CN,
      styles: {},
      sheetOrder,
      sheets
    }
  }
}

export const hasExcelFormulas = (data: IWorkbookData): boolean =>
  Object.values(data.sheets).some((sheet) =>
    Object.values(sheet.cellData || {}).some((row) =>
      Object.values<ICellData>(row).some((cell) => Boolean(cell?.f))
    )
  )
