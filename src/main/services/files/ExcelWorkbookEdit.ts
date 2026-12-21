import { isProtectedWorkbook } from '../../../shared/excelPreview'
import { verifyExcelSave } from './ExcelSaveVerification'
import JSZip from 'jszip'
import { fromArrayBuffer, loadWorkbook, workbookToBytes } from '@office-kit/xlsx/io'
import {
  addWorksheet,
  getSheet,
  moveSheet,
  removeSheet,
  setSheetState,
  type Workbook
} from '@office-kit/xlsx/workbook'
import { isFormulaValue, makeFormula, type Cell } from '@office-kit/xlsx/cell'
import {
  ensureCell,
  getColumnDimension,
  getMergedRangeAt,
  mergeCells,
  removeAllMergedRanges,
  setColumnDimension,
  setFreezePanes,
  setRowDimension,
  setSheetTabColor
} from '@office-kit/xlsx/worksheet'
import {
  getCellAlignment,
  getCellBorder,
  getCellFont,
  setCellBorder,
  setCellAlignment,
  setCellFont,
  clearCellBackground,
  setCellBackgroundColor,
  setCellNumberFormat,
  type Color,
  type SideStyle
} from '@office-kit/xlsx/styles'
import { restructure } from '../documentEngines/excel/structure'
import { refreshCharts, isCellImage } from '../documentEngines/excel/objects'
import {
  BorderStyleTypes,
  CellValueType,
  HorizontalAlign,
  VerticalAlign,
  WrapStrategy,
  type IColorStyle,
  type ICellData,
  type IStyleData,
  type IWorkbookData
} from '@univerjs/core'

// A signed file loses its signature on write. Never run macros or rewrite controls.
export async function canPreserveExcelWorkbook(bytes: Uint8Array): Promise<boolean> {
  return canEdit(await JSZip.loadAsync(bytes))
}
function canEdit(zip: JSZip) {
  return !Object.keys(zip.files).some((name) =>
    /^(?:xl\/(?:vbaProject\.bin|activeX\/|ctrlProps\/)|_xmlsignatures\/)/i.test(name)
  )
}

const equal = (
  a: object | string | number | boolean | null | void,
  b: object | string | number | boolean | null | void
) => JSON.stringify(a) === JSON.stringify(b)
const styleFor = (cell: ICellData | undefined, data: IWorkbookData): IStyleData =>
  typeof cell?.s === 'string' ? data.styles?.[cell.s] || {} : cell?.s || {}
const argb = (color?: Pick<IColorStyle, 'rgb'> | null | void): Color | undefined => {
  const rgb = color?.rgb?.replace('#', '')
  return rgb && /^[\da-f]{6,8}$/i.test(rgb)
    ? { rgb: rgb.length === 6 ? 'FF' + rgb : rgb }
    : undefined
}
function applyStyle(book: Workbook, cell: Cell, before: IStyleData, after: IStyleData) {
  const changed = (key: keyof IStyleData) => !equal(before[key], after[key])
  if (['ff', 'fs', 'bl', 'it', 'ul', 'st', 'cl'].some((key) => changed(key as keyof IStyleData))) {
    const font = { ...getCellFont(book, cell) }
    if (changed('ff')) font.name = after.ff || undefined
    if (changed('fs')) font.size = after.fs || undefined
    if (changed('bl')) font.bold = Boolean(after.bl)
    if (changed('it')) font.italic = Boolean(after.it)
    if (changed('ul')) font.underline = after.ul?.s ? 'single' : undefined
    if (changed('st')) font.strike = Boolean(after.st?.s)
    if (changed('cl')) font.color = argb(after.cl)
    setCellFont(book, cell, font)
  }
  if (changed('bg')) {
    const color = argb(after.bg)
    if (color) setCellBackgroundColor(book, cell, color)
    else clearCellBackground(book, cell)
  }
  if (changed('n')) setCellNumberFormat(book, cell, after.n?.pattern || 'General')
  if (changed('ht') || changed('vt') || changed('tb') || changed('tr')) {
    const alignment = { ...getCellAlignment(book, cell) }
    if (changed('ht'))
      alignment.horizontal = !after.ht
        ? undefined
        : after.ht === HorizontalAlign.CENTER
          ? 'center'
          : after.ht === HorizontalAlign.RIGHT
            ? 'right'
            : after.ht === HorizontalAlign.JUSTIFIED
              ? 'justify'
              : 'left'
    if (changed('vt'))
      alignment.vertical = !after.vt
        ? undefined
        : after.vt === VerticalAlign.TOP
          ? 'top'
          : after.vt === VerticalAlign.MIDDLE
            ? 'center'
            : 'bottom'
    if (changed('tb')) alignment.wrapText = after.tb === WrapStrategy.WRAP
    if (changed('tr')) alignment.textRotation = after.tr?.a || 0
    setCellAlignment(book, cell, alignment)
  }
  if (changed('bd')) {
    const border = { ...getCellBorder(book, cell) }
    const styles: Partial<Record<BorderStyleTypes, SideStyle>> = {
      [BorderStyleTypes.THIN]: 'thin',
      [BorderStyleTypes.MEDIUM]: 'medium',
      [BorderStyleTypes.THICK]: 'thick',
      [BorderStyleTypes.DOUBLE]: 'double',
      [BorderStyleTypes.DOTTED]: 'dotted',
      [BorderStyleTypes.DASHED]: 'dashed',
      [BorderStyleTypes.DASH_DOT]: 'dashDot',
      [BorderStyleTypes.DASH_DOT_DOT]: 'dashDotDot',
      [BorderStyleTypes.HAIR]: 'hair'
    }
    for (const [key, side] of [
      ['t', 'top'],
      ['b', 'bottom'],
      ['l', 'left'],
      ['r', 'right']
    ] as const) {
      const value = after.bd?.[key]
      if (!equal(before.bd?.[key], value))
        border[side] = value
          ? { style: styles[value.s] || 'thin', color: argb(value.cl) }
          : undefined
    }
    setCellBorder(book, cell, border)
  }
}

/** Apply the edited grid to the original workbook, retaining untouched rich values and metadata. */
export async function exportExcelEdits(
  bytes: Uint8Array,
  before: IWorkbookData,
  after: IWorkbookData
): Promise<Uint8Array> {
  if (!after.sheetOrder?.length || after.sheetOrder.some((id) => !after.sheets[id]))
    throw new Error('A workbook must contain at least one worksheet')
  const zip = await JSZip.loadAsync(bytes)
  if (!canEdit(zip))
    throw new Error(
      'This workbook contains unsupported Office objects and is read-only in the built-in editor'
    )
  const names = after.sheetOrder.map((id) => after.sheets[id].name)
  if (new Set(names.map((name) => (name || '').toLowerCase())).size !== names.length)
    throw new Error('Worksheet names must be unique')
  const workbook = await loadWorkbook(fromArrayBuffer(bytes))
  if (isProtectedWorkbook(workbook)) throw new Error('This workbook is protected and read-only')
  if (
    before.sheetOrder.length !== workbook.sheets.filter((e) => e.kind === 'worksheet').length ||
    new Set(before.sheetOrder).size !== before.sheetOrder.length
  )
    throw new Error('Worksheet list changed')
  const existing = new Map(
    before.sheetOrder.map((id) => {
      const sheet = getSheet(workbook, before.sheets[id].name!)
      if (!sheet) throw new Error('Worksheet no longer exists')
      return [id, sheet] as const
    })
  )
  if (
    new Set(existing.values()).size !== existing.size ||
    after.sheetOrder.some((id) => !after.sheets[id]?.name?.trim()) ||
    before.sheetOrder.some((id) => Boolean(after.sheets[id]) !== after.sheetOrder.includes(id))
  )
    throw new Error('Invalid worksheet list')
  const structureChanged =
    !equal(before.sheetOrder, after.sheetOrder) ||
    before.sheetOrder.some((id) => before.sheets[id].name !== after.sheets[id]?.name)
  if (structureChanged && workbook.sheets.some((entry) => entry.kind === 'chartsheet'))
    throw new Error('Cannot reorder worksheets around chart sheets')
  for (const [id, sheet] of existing)
    if (!after.sheets[id]) {
      restructure(workbook, sheet, { remove: true })
      removeSheet(workbook, sheet.title)
    }
  // Only rename changed sheets. Temporary names allow swaps without collisions.
  let temporary = 0
  for (const [id, sheet] of existing)
    if (after.sheets[id] && after.sheets[id].name !== sheet.title) {
      let title: string
      do {
        title = '__ncurator_' + ++temporary
      } while (getSheet(workbook, title) || names.includes(title))
      restructure(workbook, sheet, { title })
    }
  for (const [index, id] of after.sheetOrder.entries()) {
    const current = after.sheets[id],
      previous = before.sheets[id]
    const title = current.name || 'Sheet'
    const sheet = existing.get(id) ?? addWorksheet(workbook, title)
    if (sheet.title !== title) restructure(workbook, sheet, { title })
    if (structureChanged && workbook.sheets[index]?.sheet !== sheet)
      moveSheet(workbook, title, index)
    if (Boolean(previous?.hidden) !== Boolean(current.hidden))
      setSheetState(workbook, title, current.hidden ? 'hidden' : 'visible')
    if (!equal(previous?.tabColor, current.tabColor)) {
      const color = argb({ rgb: current.tabColor })
      if (color) setSheetTabColor(sheet, color)
      else if (sheet.sheetProperties) delete sheet.sheetProperties.tabColor
    }
    const oldMerges = previous?.mergeData ?? [],
      newMerges = current.mergeData ?? []
    if (!equal(oldMerges, newMerges)) removeAllMergedRanges(sheet)
    const rows = new Set([
      ...Object.keys(previous?.cellData || {}),
      ...Object.keys(current.cellData || {})
    ])
    for (const row of rows) {
      const rowIndex = Number(row)
      const oldRow = previous?.cellData?.[rowIndex] || {},
        newRow = current.cellData?.[rowIndex] || {}
      for (const col of new Set([...Object.keys(oldRow), ...Object.keys(newRow)])) {
        const column = Number(col),
          oldCell = oldRow[column],
          newCell = newRow[column]
        const oldStyle = styleFor(oldCell, before),
          newStyle = styleFor(newCell, after)
        const oldText = oldCell?.p?.body?.dataStream,
          newText = newCell?.p?.body?.dataStream
        const valueChanged =
          oldCell?.f !== newCell?.f || !equal(oldCell?.v, newCell?.v) || oldText !== newText
        const styleChanged = !equal(oldStyle, newStyle)
        if (!valueChanged && !styleChanged) continue
        const r = rowIndex + 1,
          c = column + 1
        const merged = getMergedRangeAt(sheet, r, c)
        if (merged && (merged.minRow !== r || merged.minCol !== c)) {
          if (valueChanged && (newCell?.v != null || newCell?.f || newText))
            throw new Error('Cannot write inside a merged cell')
          continue
        }
        const cell = ensureCell(sheet, r, c)
        if (valueChanged) {
          if (
            isFormulaValue(cell.value) &&
            cell.value.t !== 'normal' &&
            (!oldCell?.f || oldCell.f !== newCell?.f)
          )
            throw new Error('Cannot replace part of a grouped formula')
          const value =
            newCell?.t === CellValueType.BOOLEAN && newCell.v != null
              ? Boolean(newCell.v)
              : newCell?.v
          if (newCell?.f) {
            const original = cell.value
            if (newCell.f !== oldCell?.f || !isFormulaValue(original))
              cell.value = makeFormula(newCell.f.replace(/^=/, ''), {
                cachedValue: value ?? undefined
              })
            else if (
              (original.t === 'normal' || (original.t === 'shared' && original.formula)) &&
              !isCellImage(original.formula)
            )
              cell.value = {
                ...original,
                cachedValue: value ?? undefined,
                cachedValueType: undefined
              }
          } else if (newText !== undefined) cell.value = newText.replace(/\r\n$/, '')
          else cell.value = value ?? null
        }
        if (styleChanged) applyStyle(workbook, cell, oldStyle, newStyle)
      }
    }
    for (const key of new Set([
      ...Object.keys(previous?.rowData || {}),
      ...Object.keys(current.rowData || {})
    ])) {
      const index = Number(key),
        old = previous?.rowData?.[index],
        next = current.rowData?.[index]
      if (!equal(old, next)) {
        setRowDimension(sheet, index + 1, {
          ...sheet.rowDimensions.get(index + 1),
          height: next?.h ? next.h / 1.333 : undefined,
          customHeight: Boolean(next?.h),
          hidden: Boolean(next?.hd)
        })
      }
    }
    for (const key of new Set([
      ...Object.keys(previous?.columnData || {}),
      ...Object.keys(current.columnData || {})
    ])) {
      const index = Number(key),
        old = previous?.columnData?.[index],
        next = current.columnData?.[index]
      if (!equal(old, next)) {
        setColumnDimension(sheet, index + 1, {
          ...getColumnDimension(sheet, index + 1),
          width: next?.w ? next.w / 7 : undefined,
          customWidth: Boolean(next?.w),
          hidden: Boolean(next?.hd)
        })
      }
    }
    if (!equal(oldMerges, newMerges))
      for (const merge of newMerges)
        mergeCells(sheet, {
          minRow: merge.startRow + 1,
          minCol: merge.startColumn + 1,
          maxRow: merge.endRow + 1,
          maxCol: merge.endColumn + 1
        })
    if (!equal(previous?.freeze, current.freeze)) {
      const freeze = current.freeze
      setFreezePanes(sheet, freeze ? { rows: freeze.ySplit, cols: freeze.xSplit } : undefined)
    }
  }
  workbook.calcProperties = { ...workbook.calcProperties, fullCalcOnLoad: true }
  workbook.passthrough?.delete('xl/calcChain.xml')
  refreshCharts(workbook)
  const output = await workbookToBytes(workbook)
  await verifyExcelSave(zip, workbook, output)
  return output
}
