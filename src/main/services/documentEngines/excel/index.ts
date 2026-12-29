import { transfer } from './report'
import { z } from 'zod'
import { loadWorkbook, workbookToBytes } from '@office-kit/xlsx/io'
import {
  getCellDisplayText,
  getCellNumberFormat,
  addNamedStyle,
  BUILTIN_NAMED_STYLES
} from '@office-kit/xlsx/styles'
import Engine from '@univerjs/engine-formula/lib/cjs/index.js'
import { axisEdit, track, sheetId, type AxisEdit } from './axes'
import { restructure, quoted } from './structure'
import {
  isCellImage,
  cellImageNames,
  validation,
  highlight,
  addChart,
  chartInfo,
  setChartLabels,
  checkCharts,
  refreshCharts,
  absolute
} from './objects'
import {
  loadImage,
  addImageAt,
  listImagesOnSheet,
  listChartsOnSheet
} from '@office-kit/xlsx/drawing'
import { formatter } from './format'
import { fromBuffer } from '@office-kit/xlsx/node'
import {
  removeSheet,
  setSheetState,
  getSheetState,
  setActiveSheet,
  addWorksheet,
  addDefinedName,
  removeDefinedName,
  moveSheet,
  createWorkbook,
  getSheet,
  getSheetByIndex,
  type Workbook as Book
} from '@office-kit/xlsx/workbook'
import {
  addPivotTable,
  refreshPivotTable,
  removePivotTable,
  getPivotSourceFields,
  setComment,
  setHyperlink,
  removeHyperlink,
  makeFilterColumn,
  getCell,
  addExcelTable,
  removeTable,
  setColumnWidth,
  setRowHeight,
  setFreezePanes,
  getFreezePanes,
  setAutoFilter,
  makeAutoFilter,
  getValueExtent,
  ensureCell,
  insertRows,
  deleteRows,
  getMergedRangeAt,
  mergeCells,
  unmergeCells,
  setCell,
  type Worksheet as Sheet
} from '@office-kit/xlsx/worksheet'
import {
  cellValueAsPrimitive,
  isFormulaValue,
  makeFormula,
  type Cell as NativeCell
} from '@office-kit/xlsx/cell'
import {
  boundariesToRangeString,
  columnIndexFromLetter,
  isValidCellRef,
  isValidColumnLetter,
  isValidColumnNumber,
  isValidRangeRef,
  parseSheetRange,
  tupleToCoordinate,
  rangeBoundaries
} from '@office-kit/xlsx/utils'
import path from 'node:path'
import { opened, DocumentError, FileBinding, openFile, sdkObject } from '../runtime/file'

export type CellValue = string | number | boolean | Date | null
export type CalculationState = 'value' | 'pending' | 'calculated' | 'error' | 'unsupported'

export type CellSnapshot = {
  readonly address: string
  readonly value: CellValue
  readonly formula: string | null
  readonly numberFormat: string
  readonly calculationState: CalculationState
  readonly error?: string
}

export type CellStyle = {
  alignment?: 'left' | 'center' | 'right'
  fontFamily?: string
  fontSize?: number
  color?: string
  fill?: string
  bold?: boolean
  italic?: boolean
  numberFormat?: string
  wrapText?: boolean
  border?: { color: string; style: 'thin' | 'medium' | 'thick' | 'dashed' | 'dotted' | 'double' }
}
export type ChartInfo = {
  readonly index: number
  readonly title: string | null
  readonly series: readonly {
    readonly kind: string
    readonly name?: string
    readonly nameRef?: string
    readonly categories?: string
    readonly values?: string
  }[]
}
export type ChartLabels = { title?: string; seriesNames?: readonly string[] }
export type SheetChart = {
  kind: 'column' | 'bar' | 'line' | 'pie' | 'doughnut' | 'area' | 'scatter'
  categories: string
  series: readonly { name: string; values: string; kind?: 'line' | 'column' }[]
  title?: string
  at: string
  widthPx?: number
  heightPx?: number
}
export type Validation = {
  type: 'whole' | 'decimal' | 'list' | 'date' | 'time' | 'textLength' | 'custom'
  operator?:
    | 'between'
    | 'notBetween'
    | 'equal'
    | 'notEqual'
    | 'lessThan'
    | 'greaterThan'
    | 'lessThanOrEqual'
    | 'greaterThanOrEqual'
  formula1: string
  formula2?: string
  allowBlank?: boolean
  error?: string
}
export type CellPreview = {
  path: string
  width: number
  height: number
  sheet: string
  address: string
  approximate: boolean
  renderer: string
  unresolved: number
  clipped: boolean
}
export type ScanOptions = { sheet: string; columns: string; fromRow?: number; toRow?: number }
type State = {
  book: Book
  edits: AxisEdit[]
  revision: number
  calculated: number
  readOnly: boolean
}
type Position = { state: State; sheet: Sheet; row: number; col: number }

async function calculate(state: State) {
  const { book, revision } = state
  const { recalculateWorkbook } = await import('./recalculate')
  await recalculateWorkbook(book, () => state.revision === revision)
  state.calculated = revision
}
async function render(state: State, sheet: Sheet, box: ReturnType<typeof rangeBoundaries>) {
  const { renderCells } = await import('./render')
  if (state.calculated !== state.revision) await calculate(state)
  return renderCells(state.book, sheet, box)
}

function valid(value: CellValue) {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value)) ||
    (value instanceof Date && Number.isFinite(value.getTime()))
  )
    return value
  throw new DocumentError('INVALID_CELL_VALUE')
}

function invalidAddress(address: string, relatedApi: 'Worksheet.cell' | 'Worksheet.range') {
  return new DocumentError('INVALID_ADDRESS', {
    parameter: 'address',
    actual: typeof address === 'number' || typeof address === 'string' ? address : typeof address,
    expected: relatedApi === 'Worksheet.cell' ? 'A1' : 'A1:B2',
    relatedApi
  })
}

function position(sheet: Sheet, state: State, address: string) {
  if (typeof address !== 'string' || !isValidCellRef(address))
    throw invalidAddress(address, 'Worksheet.cell')
  const box = rangeBoundaries(address)
  const current = track(box, sheetId(state.book, sheet), state.edits)
  return {
    state,
    sheet,
    get row() {
      return current().minRow
    },
    get col() {
      return current().minCol
    }
  }
}

function writable(state: State) {
  if (state.readOnly) throw new DocumentError('UNSUPPORTED_WRITE')
}

function checkCell(p: Position) {
  writable(p.state)
  const merged = getMergedRangeAt(p.sheet, p.row, p.col)
  if (merged && (merged.minRow !== p.row || merged.minCol !== p.col))
    throw new DocumentError('MERGED_CELL')
  const current = getCell(p.sheet, p.row, p.col)
  if (current && isFormulaValue(current.value) && current.value.t !== 'normal')
    throw new DocumentError('UNSUPPORTED_FORMULA')
  return current
}

function formula(value: string) {
  if (typeof value !== 'string' || !value.startsWith('=') || !value.slice(1).trim())
    throw new DocumentError('INVALID_FORMULA')
  return makeFormula(value)
}

function write(p: Position, value: NativeCell['value']) {
  const current = checkCell(p)
  const stored = value instanceof Date ? new Date(value) : value
  if (current) current.value = stored
  else setCell(p.sheet, p.row, p.col, stored)
  p.state.revision++
}

function status(state: State, v: NativeCell['value']): CalculationState {
  if (!isFormulaValue(v)) return 'value'
  if (state.revision !== state.calculated) return 'pending'
  if (isCellImage(v.formula)) return 'unsupported'
  if (v.cachedValueType === 'error') return 'error'
  return v.cachedValue === undefined ? 'unsupported' : 'calculated'
}

function readValue(state: State, sheet: Sheet, cell: NativeCell | undefined): CellValue {
  if (!cell) return null
  const raw = cell.value
  if (isFormulaValue(raw)) {
    const outcome = status(state, raw)
    if (outcome !== 'calculated')
      throw new DocumentError('FORMULA_' + outcome.toUpperCase(), {
        sheet: sheet.title,
        address: tupleToCoordinate(cell.col, cell.row),
        calculationState: outcome,
        ...(outcome === 'pending'
          ? { relatedApi: 'Workbook.recalculate', snapshotApi: 'Range.cells' }
          : { relatedApi: 'Range.cells', formula: readFormula(cell) ?? undefined })
      })
    return raw.cachedValue ?? null
  }
  const result = cellValueAsPrimitive(raw)
  return result instanceof Date ? new Date(result) : result
}

function readText(state: State, sheet: Sheet, cell: NativeCell | undefined) {
  if (!cell) return ''
  if (isFormulaValue(cell.value)) readValue(state, sheet, cell)
  return getCellDisplayText(state.book, cell)
}

const readFormula = (cell: NativeCell | undefined) =>
  cell && isFormulaValue(cell.value) ? '=' + cell.value.formula : null
const readFormat = (state: State, cell: NativeCell | undefined) =>
  cell ? getCellNumberFormat(state.book, cell) : 'General'

/**
 * @api 公式为 pending 时（含重开文件后），先 await workbook.recalculate() 再读值。
 * @apiFor value text calculationState
 */
export class Cell {
  get comment(): { author: string; text: string } | null {
    const item = this.#p.sheet.legacyComments.find((v) => v.ref === this.address)
    return item ? { author: item.author, text: item.text } : null
  }
  set comment(value: { author: string; text: string } | null) {
    writable(this.#p.state)
    const sheet = this.#p.sheet,
      ref = this.address
    if (value === null) sheet.legacyComments = sheet.legacyComments.filter((v) => v.ref !== ref)
    else if (typeof value.text === 'string' && typeof value.author === 'string')
      setComment(sheet, { ref, author: value.author, text: value.text })
    else throw new DocumentError('INVALID_COMMENT')
  }
  get hyperlink(): string | null {
    const link = this.#p.sheet.hyperlinks.find((v) => v.ref === this.address)
    return link?.target ?? (link?.location ? '#' + link.location : null)
  }
  set hyperlink(value: string | null) {
    writable(this.#p.state)
    if (value === null) removeHyperlink(this.#p.sheet, this.address)
    else if (/^(https?:|mailto:|#).+/i.test(value))
      setHyperlink(
        this.#p.sheet,
        this.address,
        value.startsWith('#') ? { location: value.slice(1) } : { target: value }
      )
    else throw new DocumentError('INVALID_LINK')
  }

  readonly #p: Position
  constructor(p: Position) {
    this.#p = p
    return sdkObject(this)
  }
  get #cell() {
    return getCell(this.#p.sheet, this.#p.row, this.#p.col)
  }
  get address(): string {
    return tupleToCoordinate(this.#p.col, this.#p.row)
  }
  get calculationState(): CalculationState {
    return status(this.#p.state, this.#cell?.value ?? null)
  }
  get value(): CellValue {
    return readValue(this.#p.state, this.#p.sheet, this.#cell)
  }
  set value(value: CellValue) {
    write(this.#p, valid(value))
  }
  get formula(): string | null {
    return readFormula(this.#cell)
  }
  set formula(value: string) {
    write(this.#p, formula(value))
  }
  get text(): string {
    return readText(this.#p.state, this.#p.sheet, this.#cell)
  }
  get numberFormat(): string {
    return readFormat(this.#p.state, this.#cell)
  }
  set numberFormat(value: string) {
    this.setStyle({ numberFormat: value })
  }
  setStyle(style: CellStyle): void {
    const { sheet, state, row, col } = this.#p
    writable(state)
    const apply = formatter(state.book, style)
    apply(ensureCell(sheet, row, col))
  }
}

/**
 * @api 公式为 pending 时（含重开文件后），先 await workbook.recalculate() 再读值。
 * @apiFor values texts cells
 */
export class Range {
  copyTo(topLeft: string): void {
    writable(this.#state)
    transfer(this.#sheet, this.#box, topLeft)
    this.#state.revision++
  }
  sort(column: number, direction: 'asc' | 'desc' = 'asc'): void {
    writable(this.#state)
    if (
      !Number.isInteger(column) ||
      column < 1 ||
      column > this.columnCount ||
      !['asc', 'desc'].includes(direction)
    )
      throw new DocumentError('INVALID_SORT')
    const b = this.#box
    const rows = Array.from({ length: this.rowCount }, (_, i) => {
      const row = b.minRow + i
      return {
        row,
        key: readValue(this.#state, this.#sheet, getCell(this.#sheet, row, b.minCol + column - 1))
      }
    })
    const collator = new Intl.Collator('zh-CN', { numeric: true })
    rows.sort(({ key: a }, { key: b }) => {
      if (a === null || b === null) return Number(a === null) - Number(b === null)
      return (
        (direction === 'asc' ? 1 : -1) *
        ((typeof a === 'number' && typeof b === 'number') ||
        (a instanceof Date && b instanceof Date)
          ? +a - +b
          : collator.compare(String(a), String(b)))
      )
    })
    transfer(
      this.#sheet,
      b,
      tupleToCoordinate(b.minCol, b.minRow),
      new Map(rows.map(({ row }, i) => [row, b.minRow + i]))
    )
    this.#state.revision++
  }
  autoFitColumns(maxWidth = 80): void {
    writable(this.#state)
    if (!Number.isFinite(maxWidth) || maxWidth < 1 || maxWidth > 255)
      throw new DocumentError('INVALID_BOUNDS')
    const b = this.#box,
      widths = new Map<number, number>()
    for (const [r, row] of this.#sheet.rows) {
      if (r < b.minRow || r > b.maxRow) continue
      for (const [c, cell] of row) {
        if (c < b.minCol || c > b.maxCol) continue
        const value = readValue(this.#state, this.#sheet, cell)
        if (value === null) continue
        for (const line of String(value).split('\n')) {
          const width = Array.from(line).reduce(
            (sum, ch) => sum + (ch.charCodeAt(0) > 255 ? 2 : 1),
            2
          )
          widths.set(c, Math.max(widths.get(c) ?? 0, Math.min(maxWidth, width)))
        }
      }
    }
    for (const [col, width] of widths) setColumnWidth(this.#sheet, col, width)
  }

  readonly #sheet: Sheet
  readonly #state: State
  readonly #bounds: () => ReturnType<typeof rangeBoundaries>
  get #box() {
    return this.#bounds()
  }
  constructor(sheet: Sheet, state: State, address: string) {
    if (typeof address !== 'string' || !isValidRangeRef(address))
      throw invalidAddress(address, 'Worksheet.range')
    this.#bounds = track(rangeBoundaries(address), sheetId(state.book, sheet), state.edits)
    this.#sheet = sheet
    this.#state = state
    return sdkObject(this)
  }
  get address(): string {
    return boundariesToRangeString(this.#box)
  }
  get sheetName(): string {
    return this.#sheet.title
  }
  async render(): Promise<CellPreview> {
    return render(this.#state, this.#sheet, this.#box)
  }
  get rowCount(): number {
    return this.#box.maxRow - this.#box.minRow + 1
  }
  get columnCount(): number {
    return this.#box.maxCol - this.#box.minCol + 1
  }

  #read<T>(
    fn: (cell: NativeCell | undefined, row: number, col: number) => T
  ): readonly (readonly T[])[] {
    const { minRow, minCol } = this.#box
    return Object.freeze(
      Array.from({ length: this.rowCount }, (_, r) =>
        Object.freeze(
          Array.from({ length: this.columnCount }, (_, c) =>
            fn(getCell(this.#sheet, r + minRow, c + minCol), r + minRow, c + minCol)
          )
        )
      )
    )
  }
  #each(fn: (p: Position, r: number, c: number) => void) {
    const { minRow, minCol, maxRow, maxCol } = this.#box
    for (let row = minRow; row <= maxRow; row++)
      for (let col = minCol; col <= maxCol; col++)
        fn({ state: this.#state, sheet: this.#sheet, row, col }, row - minRow, col - minCol)
  }
  #assign<T>(matrix: readonly (readonly T[])[], convert: (value: T) => NativeCell['value']) {
    if (!Array.isArray(matrix) || matrix.length !== this.rowCount)
      throw new DocumentError('RANGE_SIZE_MISMATCH')
    for (const row of matrix)
      if (!Array.isArray(row) || row.length !== this.columnCount)
        throw new DocumentError('RANGE_SIZE_MISMATCH')
    // Check the entire rectangle before writing, including sparse array holes.
    this.#each((p, r, c) => {
      checkCell(p)
      convert(matrix[r][c])
    })
    this.#each((p, r, c) => write(p, convert(matrix[r][c])))
  }
  get cells(): readonly (readonly CellSnapshot[])[] {
    return this.#read((cell, row, col) => {
      const raw = cell?.value ?? null
      const calculationState = status(this.#state, raw)
      return Object.freeze({
        address: tupleToCoordinate(col, row),
        value:
          calculationState === 'value' || calculationState === 'calculated'
            ? readValue(this.#state, this.#sheet, cell)
            : null,
        formula: readFormula(cell),
        numberFormat: readFormat(this.#state, cell),
        calculationState,
        ...(calculationState === 'error' && isFormulaValue(raw)
          ? { error: String(raw.cachedValue) }
          : {})
      })
    })
  }
  /** @api 读取结果是只读快照。修改单元格后须重新读取 values。 */
  get values(): readonly (readonly CellValue[])[] {
    return this.#read((cell) => readValue(this.#state, this.#sheet, cell))
  }
  set values(rows: readonly (readonly CellValue[])[]) {
    this.#assign(rows, valid)
  }
  get formulas(): readonly (readonly (string | null)[])[] {
    return this.#read(readFormula)
  }
  set formulas(rows: readonly (readonly string[])[]) {
    this.#assign(rows, formula)
  }
  get texts(): readonly (readonly string[])[] {
    return this.#read((cell) => readText(this.#state, this.#sheet, cell))
  }
  get numberFormats(): readonly (readonly string[])[] {
    return this.#read((cell) => readFormat(this.#state, cell))
  }
  set numberFormat(value: string) {
    this.setStyle({ numberFormat: value })
  }
  setStyle(style: CellStyle): void {
    writable(this.#state)
    const apply = formatter(this.#state.book, style)
    this.#each(({ sheet, row, col }) => apply(ensureCell(sheet, row, col)))
  }
  clear(): void {
    this.#each(checkCell)
    this.#each((p) => write(p, null))
  }
  merge(): void {
    writable(this.#state)
    mergeCells(this.#sheet, { ...this.#box })
    this.#state.revision++
  }
  unmerge(): void {
    writable(this.#state)
    if (unmergeCells(this.#sheet, this.#box)) this.#state.revision++
  }

  addValidation(options: Validation): void {
    writable(this.#state)
    validation(this.#sheet, this.address, options)
  }
  addConditionalFormat(formula: string, style: { fill: string }): void {
    writable(this.#state)
    highlight(this.#state.book, this.#sheet, this.address, formula, style.fill)
  }
  fillFormula(seed: string): void {
    writable(this.#state)
    formula(seed)
    const builder = new Engine.LexerTreeBuilder()
    try {
      const rows = Array.from({ length: this.rowCount }, (_, r) =>
        Array.from({ length: this.columnCount }, (_, c) =>
          r || c ? builder.moveFormulaRefOffset(seed, c, r) : seed
        )
      )
      this.#assign(rows, formula)
    } finally {
      builder.dispose()
    }
  }
}

export type PivotOptions = {
  name?: string
  grandTotalCaption?: string
  source: { sheet: string; ref: string }
  anchor: string
  rows?: readonly string[]
  columns?: readonly string[]
  values: readonly {
    field: string
    aggregate: 'sum' | 'count' | 'average' | 'max' | 'min'
    name?: string
  }[]
  layout?: 'compact' | 'outline' | 'tabular'
  subtotals?: 'top' | 'bottom' | 'off'
}
function pivotCaption(value: string | undefined): string | undefined {
  if (value !== undefined && (typeof value !== 'string' || !value.trim()))
    throw new DocumentError('INVALID_PIVOT', {
      parameter: 'grandTotalCaption',
      expected: 'non-empty string'
    })
  return value
}
export type PrintLayout = {
  orientation?: 'landscape' | 'portrait'
  paperSize?: number
  fitToWidth?: number
  fitToHeight?: number
}
export class Worksheet {
  #scope() {
    sheetId(this.#state.book, this.#sheet)
    return this.#state.book.sheets.findIndex((s) => s.sheet === this.#sheet)
  }
  get printArea(): string | null {
    const scope = this.#scope()
    const ref = this.#state.book.definedNames.find(
      (n) => n.scope === scope && n.name === '_xlnm.Print_Area'
    )?.value
    return ref ? ref.slice(ref.lastIndexOf('!') + 1).replaceAll('$', '') : null
  }
  set printArea(value: string | null) {
    writable(this.#state)
    const scope = this.#scope(),
      name = '_xlnm.Print_Area',
      book = this.#state.book
    if (value !== null && !isValidRangeRef(value)) throw new DocumentError('INVALID_ADDRESS')
    removeDefinedName(book, name, scope)
    if (value !== null)
      addDefinedName(book, { name, scope, value: quoted(this.name) + absolute(value) })
  }
  setPrintLayout(options: PrintLayout): void {
    writable(this.#state)
    const count = z.number().int().min(0).max(32767)
    const patch = z
      .strictObject({
        orientation: z.enum(['landscape', 'portrait']).optional(),
        paperSize: count.optional(),
        fitToWidth: count.optional(),
        fitToHeight: count.optional()
      })
      .safeParse(options).data
    if (!patch) throw new DocumentError('INVALID_PRINT_LAYOUT')
    this.#sheet.pageSetup = { ...this.#sheet.pageSetup, ...patch }
    if (patch.fitToHeight !== undefined || patch.fitToWidth !== undefined) {
      const props = (this.#sheet.sheetProperties ??= {})
      props.pageSetUpPr = { ...props.pageSetUpPr, fitToPage: true }
      delete this.#sheet.pageSetup.scale
    }
  }
  get hidden(): boolean {
    return getSheetState(this.#state.book, this.name) !== 'visible'
  }
  #ensureVisible() {
    const book = this.#state.book
    const other = book.sheets.find(
      (s) => s.sheet !== this.#sheet && getSheetState(book, s.sheet.title) === 'visible'
    )
    if (!other) throw new DocumentError('LAST_VISIBLE_SHEET')
    if (this.#scope() === book.activeSheetIndex) setActiveSheet(book, other.sheet.title)
  }
  set hidden(value: boolean) {
    writable(this.#state)
    if (value) this.#ensureVisible()
    setSheetState(this.#state.book, this.name, value ? 'hidden' : 'visible')
  }
  duplicate(name: string): Worksheet {
    writable(this.#state)
    const s = this.#sheet
    if (
      s.tables.length ||
      s.pivotTables?.length ||
      s.oleObjects.length ||
      s.controls.length ||
      s.threadedComments?.length
    )
      throw new DocumentError('UNSUPPORTED_SHEET_COPY')
    const entry = this.#state.book.sheets[this.#scope()]
    if (entry.kind !== 'worksheet') throw new DocumentError('UNSUPPORTED_SHEET_COPY')
    const clone = structuredClone(s)
    const isolated = {
      ...this.#state.book,
      sheets: [{ ...entry, sheet: clone }],
      definedNames: [],
      activeSheetIndex: 0,
      passthrough: undefined,
      pivotCaches: undefined
    }
    restructure(isolated, clone, { title: name })
    const target = addWorksheet(this.#state.book, name)
    Object.assign(target, clone, { title: name })
    const copy = new Worksheet(target, this.#state)
    if (this.printArea) copy.printArea = this.printArea
    this.#state.revision++
    return copy
  }
  delete(): void {
    writable(this.#state)
    this.#scope()
    restructure(this.#state.book, this.#sheet, { remove: true })
    this.#ensureVisible()
    removeSheet(this.#state.book, this.name)
    this.#state.revision++
  }
  setFilter(column: number, values: readonly string[] | null): void {
    writable(this.#state)
    const filter = this.#sheet.autoFilter
    if (!filter) throw new DocumentError('MISSING_FILTER')
    const box = rangeBoundaries(filter.ref)
    if (!Number.isInteger(column) || column < 1 || column > box.maxCol - box.minCol + 1)
      throw new DocumentError('INVALID_COLUMN')
    const colId = column - 1,
      others = filter.filterColumns.filter((c) => c.colId !== colId)
    if (values) others.push(makeFilterColumn({ colId, values }))
    filter.filterColumns = others
  }

  readonly #sheet: Sheet
  readonly #state: State
  constructor(sheet: Sheet, state: State) {
    this.#sheet = sheet
    this.#state = state
    return sdkObject(this)
  }

  get name(): string {
    return this.#sheet.title
  }

  async render(): Promise<CellPreview> {
    return render(this.#state, this.#sheet, getValueExtent(this.#sheet) ?? rangeBoundaries('A1'))
  }
  get mergedRanges(): readonly string[] {
    return Object.freeze(this.#sheet.mergedCells.map((box) => boundariesToRangeString(box)))
  }

  get dataRange(): string | null {
    const extent = getValueExtent(this.#sheet)
    return extent ? boundariesToRangeString(extent) : null
  }

  get pivotTables(): readonly {
    name: string
    grandTotalCaption?: string
    source: { sheet: string; ref: string }
    anchor: string
    output?: string
  }[] {
    return (this.#sheet.pivotTables ?? []).map((p) => ({
      name: p.name,
      grandTotalCaption: p.grandTotalCaption,
      source: { ...p.source },
      anchor: p.anchor,
      output: p.renderedRef
    }))
  }
  addPivot(options: PivotOptions): string {
    writable(this.#state)
    const { source, anchor, rows, columns, values } = options
    if (!isValidCellRef(anchor) || !isValidRangeRef(source.ref) || !values?.length)
      throw new DocumentError('INVALID_PIVOT')
    const book = this.#state.book,
      fields = getPivotSourceFields(book, source)
    const lookup = (name: string) => {
      const i = fields.indexOf(name)
      if (i < 0 || fields.lastIndexOf(name) !== i)
        throw new DocumentError('INVALID_PIVOT_FIELD', { target: name, candidates: fields })
      return i
    }
    const item = addPivotTable(book, this.#sheet, {
      ...options,
      grandTotalCaption: pivotCaption(options.grandTotalCaption),
      rows: rows?.map(lookup),
      columns: columns?.map(lookup),
      values: values.map((v) => ({ ...v, field: lookup(v.field) }))
    })
    this.#state.revision++
    return item.name
  }
  #pivot(name: string) {
    const pivot = this.#sheet.pivotTables?.find((p) => p.name === name)
    if (!pivot) throw new DocumentError('MISSING_PIVOT')
    return pivot
  }
  refreshPivot(name: string, options?: { grandTotalCaption?: string | null }): void {
    writable(this.#state)
    const pivot = this.#pivot(name)
    const caption = options?.grandTotalCaption
    const updated = {
      ...pivot,
      grandTotalCaption:
        caption === undefined ? pivot.grandTotalCaption : pivotCaption(caption ?? undefined)
    }
    refreshPivotTable(this.#state.book, this.#sheet, updated)
    Object.assign(pivot, updated)
    this.#state.revision++
  }
  removePivot(name: string): void {
    writable(this.#state)
    removePivotTable(this.#sheet, this.#pivot(name))
    this.#state.revision++
  }
  get validations(): readonly {
    ranges: string[]
    type: string
    formula1?: string
    formula2?: string
  }[] {
    return this.#sheet.dataValidations.map((v) => ({
      ranges: v.sqref.ranges.map((r) => boundariesToRangeString(r)),
      type: v.type,
      formula1: v.formula1,
      formula2: v.formula2
    }))
  }
  get conditionalFormats(): readonly { ranges: string[]; type: string; formulas: string[] }[] {
    return this.#sheet.conditionalFormatting.flatMap((item) =>
      item.rules.map((rule) => ({
        ranges: item.sqref.ranges.map((r) => boundariesToRangeString(r)),
        type: rule.type,
        formulas: [...(rule.formulas ?? [])]
      }))
    )
  }
  get tables(): readonly { name: string; address: string }[] {
    return this.#sheet.tables.map((t) => ({ name: t.displayName, address: t.ref }))
  }
  addTable(name: string, address: string, style?: string): void {
    writable(this.#state)
    const range = this.range(address)
    const box = rangeBoundaries(range.address)
    if (range.rowCount < 2 || !name || isValidCellRef(name))
      throw new DocumentError('INVALID_TABLE')
    const columns = Array.from({ length: range.columnCount }, (_, i) =>
      readValue(this.#state, this.#sheet, getCell(this.#sheet, box.minRow, box.minCol + i))
    )
    if (
      !columns.every((v): v is string => typeof v === 'string' && !!v.trim()) ||
      new Set(columns.map((s) => s.toLowerCase())).size !== columns.length
    )
      throw new DocumentError('INVALID_TABLE_HEADER')
    addExcelTable(this.#state.book, this.#sheet, {
      name,
      columns,
      ref: range.address,
      style,
      autoFilter: makeAutoFilter({ ref: range.address })
    })
    this.#state.revision++
  }
  removeTable(name: string): void {
    writable(this.#state)
    removeTable(this.#sheet, name)
    this.#state.revision++
  }
  get chartCount(): number {
    return listChartsOnSheet(this.#sheet).length
  }
  /** @api 只读快照。改名称用 setChartLabels，改数值用源单元格。 */
  get charts(): readonly ChartInfo[] {
    return chartInfo(this.#sheet)
  }
  /** @api charts 的 index 从 1 开始。seriesNames 须按原顺序给全，引用单元格的名称须改源单元格。 */
  setChartLabels(index: number, labels: ChartLabels): void {
    writable(this.#state)
    setChartLabels(this.#sheet, index, labels)
  }
  /** @api 分类和数值可引用单行或单列，长度须一致。 */
  addChart(options: SheetChart): void {
    writable(this.#state)
    addChart(this.#state.book, this.#sheet, options)
    this.#state.revision++
  }
  #picture(index: number) {
    const images = listImagesOnSheet(this.#sheet)
    const item = images[index - 1]
    if (!item || item.content.kind !== 'picture')
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'index',
        actual: index,
        min: 1,
        max: images.length
      })
    return item.content.picture
  }
  imageBytes(index: number): Uint8Array {
    const image = this.#picture(index).image
    if (!image) throw new DocumentError('MISSING_IMAGE')
    return new Uint8Array(image.bytes)
  }
  replaceImage(index: number, bytes: Uint8Array): void {
    writable(this.#state)
    this.#picture(index).image = loadImage(new Uint8Array(bytes))
  }
  deleteDrawing(kind: 'chart' | 'image', index: number): void {
    writable(this.#state)
    if (kind !== 'chart' && kind !== 'image') throw new DocumentError('INVALID_DRAWING')
    const items = kind === 'chart' ? listChartsOnSheet(this.#sheet) : listImagesOnSheet(this.#sheet)
    const target = items[index - 1],
      drawing = this.#sheet.drawing
    if (!target || !drawing)
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'index',
        actual: index,
        min: 1,
        max: items.length
      })
    drawing.items = drawing.items.filter((item) => item !== target)
  }
  get imageCount(): number {
    return listImagesOnSheet(this.#sheet).length
  }
  addImage(bytes: Uint8Array, options: { at: string; widthPx: number; heightPx: number }): void {
    writable(this.#state)
    if (
      !isValidCellRef(options.at) ||
      ![options.widthPx, options.heightPx].every((n) => Number.isFinite(n) && n > 0)
    )
      throw new DocumentError('INVALID_BOUNDS')
    addImageAt(this.#sheet, options.at, bytes, options)
  }
  /** @api 列用字母或从 1 开始的序号。宽度单位为字符，范围 (0, 255]。 */
  setColumnWidth(column: number | string, width: number): void {
    writable(this.#state)
    const index = isValidColumnLetter(column) ? columnIndexFromLetter(column) : column
    if (!isValidColumnNumber(index))
      throw new DocumentError('INVALID_BOUNDS', {
        parameter: 'column',
        expected: 'A–XFD | 1–16384'
      })
    if (!Number.isFinite(width) || width <= 0 || width > 255)
      throw new DocumentError('INVALID_BOUNDS', { parameter: 'width', expected: '(0, 255]' })
    setColumnWidth(this.#sheet, index, width)
  }
  /** @api 行号从 1 开始，高度单位为 pt，范围 (0, 409]。 */
  setRowHeight(row: number, height: number): void {
    writable(this.#state)
    if (
      !Number.isInteger(row) ||
      row < 1 ||
      row > 1048576 ||
      !Number.isFinite(height) ||
      height <= 0 ||
      height > 409
    )
      throw new DocumentError('INVALID_BOUNDS')
    setRowHeight(this.#sheet, row, height)
  }
  get freezePanes(): string | null {
    return getFreezePanes(this.#sheet) ?? null
  }
  set freezePanes(topLeft: string | null) {
    writable(this.#state)
    if (topLeft !== null && !isValidCellRef(topLeft)) throw new DocumentError('INVALID_ADDRESS')
    setFreezePanes(this.#sheet, topLeft ?? undefined)
  }
  get autoFilter(): string | null {
    return this.#sheet.autoFilter?.ref ?? null
  }
  set autoFilter(address: string | null) {
    writable(this.#state)
    if (address !== null && !isValidRangeRef(address)) throw new DocumentError('INVALID_ADDRESS')
    setAutoFilter(this.#sheet, address === null ? undefined : makeAutoFilter({ ref: address }))
  }
  moveTo(index: number): void {
    writable(this.#state)
    if (!Number.isInteger(index) || index < 1 || index > this.#state.book.sheets.length)
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'index',
        actual: Number.isFinite(index) ? index : String(index),
        min: 1,
        max: this.#state.book.sheets.length
      })
    moveSheet(this.#state.book, this.name, index - 1)
    this.#state.revision++
  }
  set name(value: string) {
    writable(this.#state)
    if (value === this.name) return
    restructure(this.#state.book, this.#sheet, { title: value })
    this.#state.revision++
  }
  insertColumns(at: number, count: number = 1): void {
    this.#columns(at, count, false)
  }
  deleteColumns(at: number, count: number = 1): void {
    this.#columns(at, count, true)
  }
  #columns(at: number, count: number, remove: boolean) {
    writable(this.#state)
    if (!Number.isInteger(count) || count < 1) throw new DocumentError('INVALID_COLUMN_RANGE')
    const edit = axisEdit.safeParse({
      axis: 'column',
      sheet: sheetId(this.#state.book, this.#sheet),
      at,
      count: remove ? -count : count
    })
    if (!edit.success) throw new DocumentError('INVALID_COLUMN_RANGE')
    restructure(this.#state.book, this.#sheet, { edit: edit.data })
    this.#state.edits.push(edit.data)
    this.#state.revision++
  }
  insertRows(at: number, count: number = 1): void {
    this.#edit(at, count, false)
  }

  deleteRows(at: number, count: number = 1): void {
    this.#edit(at, count, true)
  }

  #edit(at: number, count: number, remove: boolean) {
    writable(this.#state)
    if (!Number.isInteger(count) || count < 1) throw new DocumentError('INVALID_ROW_RANGE')
    const edit = axisEdit.safeParse({
      axis: 'row',
      sheet: sheetId(this.#state.book, this.#sheet),
      at,
      count: remove ? -count : count
    })
    if (!edit.success) throw new DocumentError('INVALID_ROW_RANGE')
    const change = remove ? deleteRows : insertRows
    try {
      change(this.#state.book, this.#sheet, at, count)
    } catch (error) {
      if (!(error instanceof Error)) throw error
      throw new DocumentError('UNSUPPORTED_ROW_EDIT', error.message)
    }
    this.#state.edits.push(edit.data)
    this.#state.revision++
  }

  cell(address: string): Cell {
    return new Cell(position(this.#sheet, this.#state, address))
  }

  range(address: string): Range {
    return new Range(this.#sheet, this.#state, address)
  }
}

export class WorksheetCollection {
  readonly #state: State
  constructor(state: State) {
    this.#state = state
    return sdkObject(this)
  }

  get length(): number {
    return this.#state.book.sheets.length
  }
  /** @api 可用表名或从 1 开始的序号。 */
  get(nameOrIndex: string | number): Worksheet {
    const book = this.#state.book
    if (
      typeof nameOrIndex === 'number' &&
      (!Number.isSafeInteger(nameOrIndex) || nameOrIndex < 1 || nameOrIndex > book.sheets.length)
    ) {
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'nameOrIndex',
        actual: Number.isFinite(nameOrIndex) ? nameOrIndex : String(nameOrIndex),
        min: 1,
        max: book.sheets.length
      })
    }
    const sheet =
      typeof nameOrIndex === 'number'
        ? getSheetByIndex(book, nameOrIndex - 1)
        : getSheet(book, nameOrIndex)
    if (!sheet) throw new DocumentError('SHEET_NOT_FOUND', String(nameOrIndex))
    return new Worksheet(sheet, this.#state)
  }

  *[Symbol.iterator](): IterableIterator<Worksheet> {
    for (const entry of this.#state.book.sheets.slice()) {
      if (entry.kind === 'worksheet') yield new Worksheet(entry.sheet, this.#state)
    }
  }

  add(name: string): Worksheet {
    writable(this.#state)
    const sheet = addWorksheet(this.#state.book, name)
    this.#state.revision++
    return new Worksheet(sheet, this.#state)
  }
}

export class Workbook {
  readonly #state: State
  readonly #binding: FileBinding
  #published = 0
  #original: Book['sheets']
  private constructor(book: Book, binding: FileBinding, readOnly = false) {
    this.#state = { book, edits: [], revision: 0, calculated: -1, readOnly }
    this.#binding = binding
    this.#original = book.sheets.slice()
    return sdkObject(this)
  }

  static create(): Workbook {
    const book = createWorkbook()
    addNamedStyle(book.styles, BUILTIN_NAMED_STYLES.Normal)
    return new Workbook(book, new FileBinding('.xlsx'))
  }

  static async *scan(file: string, options: ScanOptions): AsyncIterable<readonly CellValue[]> {
    if (!['.xlsx', '.xlsm', '.xltx', '.xltm'].includes(path.extname(file).toLowerCase()))
      throw new DocumentError('UNSUPPORTED_FORMAT')
    const { scanRows } = await import('./scan')
    yield* scanRows(file, options)
  }

  static open(file: string): Promise<Workbook> {
    return opened(Workbook.prototype, Workbook.#load(file))
  }
  static async #load(file: string): Promise<Workbook> {
    const extension = path.extname(file).toLowerCase()
    if (!['.xlsx', '.xlsm', '.xltx', '.xltm'].includes(extension))
      throw new DocumentError('UNSUPPORTED_FORMAT')
    const { binding, data } = await openFile(file, extension, (bytes) =>
      loadWorkbook(fromBuffer(bytes))
    )
    return new Workbook(data, binding, extension !== '.xlsx' || Boolean(data.vbaProject))
  }

  get names(): readonly { name: string; formula: string }[] {
    return this.#state.book.definedNames
      .filter((n) => n.scope === undefined)
      .map((n) => ({ name: n.name, formula: '=' + n.value }))
  }
  defineName(name: string, sheet: string, address: string): void {
    writable(this.#state)
    const title = this.sheets.get(sheet).name
    if (
      !name ||
      this.names.some((n) => n.name.toLowerCase() === name.toLowerCase()) ||
      isValidCellRef(name)
    )
      throw new DocumentError('INVALID_NAME')
    addDefinedName(this.#state.book, { name, value: quoted(title) + absolute(address) })
    this.#state.revision++
  }
  removeName(name: string): void {
    writable(this.#state)
    if (!removeDefinedName(this.#state.book, name)) throw new DocumentError('NAME_NOT_FOUND')
    this.#state.revision++
  }
  get sheets(): WorksheetCollection {
    return new WorksheetCollection(this.#state)
  }

  /** @internal */
  rangeRef(input: string) {
    let target: ReturnType<typeof parseSheetRange>
    try {
      target = parseSheetRange(input)
    } catch {
      throw new DocumentError('INVALID_ADDRESS', input)
    }
    if (!/^\$?[A-Z]+\$?[1-9]\d*(?::\$?[A-Z]+\$?[1-9]\d*)?$/iu.test(target.range))
      throw new DocumentError('INVALID_ADDRESS', input)
    const sheet = this.sheets.get(target.sheet)
    const index = this.#original.findIndex(
      (s) => s.kind === 'worksheet' && s.sheet.title === sheet.name
    )
    if (index < 0) throw new DocumentError('STALE_REF')
    return this.#binding.ref('s' + (index + 1) + '@' + boundariesToRangeString(target.bounds))
  }

  get(ref: string): Worksheet | Range {
    const key = this.#binding.resolve(ref)
    const match = /^s([1-9]\d*)(?:@([A-Z]+\d+(?::[A-Z]+\d+)?))?$/.exec(key)
    if (!match) throw new DocumentError('STALE_REF')
    const entry = this.#original[Number(match[1]) - 1]
    if (
      entry?.kind !== 'worksheet' ||
      !this.#state.book.sheets.some((s) => s.kind === 'worksheet' && s.sheet === entry.sheet)
    )
      throw new DocumentError('STALE_REF')
    const sheet = new Worksheet(entry.sheet, this.#state)
    if (!match[2]) return sheet
    if (this.#state.edits.length !== this.#published) throw new DocumentError('STALE_REF')
    return sheet.range(match[2])
  }

  /** @internal */
  version() {
    return this.#binding.version()
  }

  /** @internal */
  inspect(ref?: string, offset = 0) {
    if (ref) {
      const sheet = this.get(ref)
      if (sheet instanceof Range) {
        // Return complete rows when possible. A row wider than the budget
        // is split into consecutive strips without visiting the rest of it.
        const total = sheet.rowCount * sheet.columnCount
        const row = Math.floor(offset / sheet.columnCount),
          column = offset % sheet.columnCount
        if (!Number.isSafeInteger(offset) || offset < 0 || offset >= total || column % 40 !== 0)
          throw new DocumentError('INVALID_CURSOR')
        const height = Math.min(
          sheet.rowCount - row,
          Math.max(1, Math.floor(40 / sheet.columnCount))
        )
        const width = Math.min(sheet.columnCount - column, 40)
        const { minCol, minRow } = rangeBoundaries(sheet.address)
        const first = tupleToCoordinate(minCol + column, minRow + row)
        const last = tupleToCoordinate(minCol + column + width - 1, minRow + row + height - 1)
        const chunk =
          total <= 40 ? sheet : this.sheets.get(sheet.sheetName).range(first + ':' + last)
        const cells = chunk.cells
        const mixed = cells.some((row) => row.some((cell) => cell.calculationState !== 'value'))
        const next = offset + height * width
        return {
          type: 'Range',
          sheet: sheet.sheetName,
          ref,
          address: sheet.address,
          rows: sheet.rowCount,
          columns: sheet.columnCount,
          ...(total > 40 ? { shownRange: chunk.address } : {}),
          ...(mixed ? { cells } : { values: cells.map((row) => row.map((cell) => cell.value)) }),
          ...(next < total ? { cursor: this.version() + ':' + next + ':' + ref } : {})
        }
      }
      return {
        type: 'Worksheet',
        ref,
        name: sheet.name,
        dataRange: sheet.dataRange,
        mergedRanges: sheet.mergedRanges,
        ...(sheet.chartCount
          ? {
              chartCount: sheet.chartCount,
              charts: sheet.charts.slice(0, 40).map(({ index, title, series }) => ({
                index,
                title,
                seriesCount: series.length,
                series: series.slice(0, 8)
              }))
            }
          : {})
      }
    }
    return {
      type: 'Workbook',
      readOnly: this.#state.readOnly,
      sheets: this.#state.book.sheets.length,
      items: this.#state.book.sheets.slice(offset, offset + 40).flatMap((entry, index) => {
        const i = index + offset
        if (entry.kind !== 'worksheet') return []
        const sheet = this.sheets.get(i + 1)
        return [
          {
            type: 'Worksheet',
            ref: this.#binding.ref('s' + (i + 1)),
            name: sheet.name,
            dataRange: sheet.dataRange,
            ...(sheet.chartCount ? { chartCount: sheet.chartCount } : {})
          }
        ]
      })
    }
  }

  /** @api 公式为 pending 时（含重开文件后），先 await workbook.recalculate() 再读值。 */
  async recalculate(): Promise<void> {
    await calculate(this.#state)
  }

  async render(): Promise<{ images: CellPreview[] }> {
    const images: CellPreview[] = []
    for (const entry of this.#state.book.sheets) {
      if (entry.kind === 'worksheet')
        images.push(await new Worksheet(entry.sheet, this.#state).render())
    }
    return { images }
  }

  /** @api 区域只查公式，整表和工作簿还查图表数据源。核对已有图表缓存需重开文件。 */
  async check(ref?: string): Promise<{
    scope: string
    formulas: number
    cellImages?: { checked: number; unchecked: number }
    chartSeries?: { checked: number; unchecked: number }
    issues: {
      sheet: string
      address: string
      code: string
      value?: string
      chart?: number
      series?: number
    }[]
    unchecked: string[]
  }> {
    const obj = ref ? this.get(ref) : undefined
    const name = obj instanceof Range ? obj.sheetName : obj?.name
    const box = obj instanceof Range ? rangeBoundaries(obj.address) : undefined
    const issues: { sheet: string; address: string; code: string; value?: string }[] = []
    let formulas = 0
    let imageNames: Set<string> | undefined
    const cellImages = { checked: 0, unchecked: 0 }
    const chartSeries = { checked: 0, unchecked: 0 }
    if (this.#state.calculated !== this.#state.revision) await calculate(this.#state)
    for (const entry of this.#state.book.sheets) {
      if (entry.kind !== 'worksheet' || (name && entry.sheet.title !== name)) continue
      if (!box) {
        const links = checkCharts(this.#state.book, entry.sheet, this.#state.revision === 0)
        chartSeries.checked += links.checked
        chartSeries.unchecked += links.unchecked
        issues.push(...links.issues)
      }
      for (const row of entry.sheet.rows.values())
        for (const cell of row.values()) {
          if (!isFormulaValue(cell.value)) continue
          if (
            box &&
            (cell.row < box.minRow ||
              cell.row > box.maxRow ||
              cell.col < box.minCol ||
              cell.col > box.maxCol)
          )
            continue
          formulas++
          if (isCellImage(cell.value.formula)) {
            const key = /^(?:_xlfn\.)?DISPIMG\s*\(\s*"([^"]+)"\s*(?:,\s*\d+\s*)?\)$/iu.exec(
              cell.value.formula
            )?.[1]
            if (!key) cellImages.unchecked++
            else {
              imageNames ??= cellImageNames(this.#state.book)
              cellImages.checked++
              if (!imageNames.has(key))
                issues.push({
                  sheet: entry.sheet.title,
                  address: tupleToCoordinate(cell.col, cell.row),
                  code: 'MISSING_CELL_IMAGE',
                  value: key
                })
              continue
            }
          }
          const result = status(this.#state, cell.value)
          if (result !== 'calculated')
            issues.push({
              sheet: entry.sheet.title,
              address: tupleToCoordinate(cell.col, cell.row),
              code: 'FORMULA_' + result.toUpperCase(),
              value: result === 'error' ? String(cell.value.cachedValue) : undefined
            })
        }
    }
    return {
      scope: box ? 'formulas' : 'formulas,chartSources',
      ...(box ? {} : { chartSeries }),
      formulas,
      ...(cellImages.checked || cellImages.unchecked ? { cellImages } : {}),
      issues,
      unchecked: ['layout', 'drawings', 'externalLinks']
    }
  }

  async #serialize() {
    writable(this.#state)
    if (!this.sheets.length) throw new DocumentError('EMPTY_WORKBOOK')
    if (this.#state.revision && this.#state.calculated !== this.#state.revision)
      await this.recalculate()
    const revision = this.#state.revision
    if (revision) refreshCharts(this.#state.book)
    const bytes = await workbookToBytes(this.#state.book)
    if (revision !== this.#state.revision) throw new DocumentError('WORKBOOK_CHANGED')
    return bytes
  }

  async #publish(file?: string) {
    const { edits } = this.#state
    const end = edits.length
    const axes = edits.slice(this.#published)
    // XLSX can reuse a removed sheet's numeric ID even within the same save.
    const current = new Set(this.#state.book.sheets.map((entry) => entry.sheet))
    const deletedSheetIds = this.#original
      .filter((entry) => entry.kind === 'worksheet' && !current.has(entry.sheet))
      .map((entry) => entry.sheetId)
    await this.#binding.save(
      () => this.#serialize(),
      file,
      axes.length || deletedSheetIds.length
        ? { kind: 'excel', axes, ...(deletedSheetIds.length && { deletedSheetIds }) }
        : undefined
    )
    this.#published = end
    this.#original = this.#state.book.sheets.slice()
  }

  save(): Promise<void> {
    return this.#publish()
  }
  saveAs(path: string): Promise<void> {
    return this.#publish(path)
  }
}
