import { parseColor, invalidOptions } from '../runtime/options'
import * as ppt from '@office-kit/pptx'
import { z } from 'zod'
import { chartSpec, readChart, updateChart } from './chartData'
import { removeWithCharts, type ChartSource } from './chartParts'
import { setChartTitle, setSeriesColor } from './chartStyle'
import { vectorPath } from './paths'
import { savePresentation } from './properties'
import {
  dimension,
  inheritedElements,
  nativeBounds,
  pageBounds,
  points,
  shapeBox,
  resizeAxis
} from './geometry'
import {
  opened,
  DocumentError,
  FileBinding,
  openFile,
  previewPath,
  sdkObject
} from '../runtime/file'

export type Bounds = { x: number; y: number; width: number; height: number }
export type ChartData = {
  kind: 'column' | 'bar' | 'line' | 'area' | 'pie' | 'doughnut'
  categories: readonly string[]
  series: readonly {
    name: string
    values: readonly (number | null)[]
    color?: string
    pointColors?: readonly (string | null)[]
  }[]
  title?: string
  dataLabels?: {
    showValue?: boolean
    showCategory?: boolean
    showSeriesName?: boolean
    showPercent?: boolean
    numberFormat?: string
    color?: string
    fontSize?: number
    bold?: boolean
  }
  legend?: 'top' | 'bottom' | 'left' | 'right' | 'none'
  gapWidthPct?: number
  gridlines?: boolean
  valueAxis?: { min?: number; max?: number; majorUnit?: number; numberFormat?: string }
}
export type TextStyle = {
  fontFamily?: string
  fontSize?: number
  color?: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
}
export type Theme = {
  name: string
  dark1: string
  dark2: string
  light1: string
  light2: string
  accent1: string
  accent2: string
  accent3: string
  accent4: string
  accent5: string
  accent6: string
  hyperlink: string
  followedHyperlink: string
}
export type SlideLayout = {
  id: string
  name: string
  master: string | null
  placeholders: readonly { name: string; type: string | null; index: number | null }[]
}
export type Point = { x: number; y: number }
export type Alignment = 'left' | 'center' | 'right' | 'justify' | 'distribute'
export type Margins = { top?: number; right?: number; bottom?: number; left?: number }
export type ShapeOptions = { x: number; y: number; fill?: string } & (
  | { preset: string; width: number; height: number }
  | { path: string; width?: number; height?: number }
)
export type ImageCrop = { left?: number; top?: number; right?: number; bottom?: number }
export type SlideElement = Element | TextBox | Table | Chart | Shape | Image
export type Overflow = { top: number; right: number; bottom: number; left: number }
export type InheritedElement = {
  readonly source: 'master' | 'layout'
  readonly id: string
  readonly kind: string
  readonly bounds: Readonly<Bounds> | null
  readonly text?: string
}
export type OverlapIssue = {
  code: 'POSSIBLE_OVERLAP'
  origin: 'existing' | 'new' | 'unknown'
  id: string
  ref?: string
  related: InheritedElement | { source: 'slide'; id: string; kind: string; bounds: Bounds }
  intersection: Bounds
  severity: 'warning'
  approximate: true
}
export type LayoutIssue = {
  code: 'TEXT_OVERFLOW' | 'OUTSIDE_CANVAS'
  origin: 'existing' | 'new' | 'unknown'
  id: string
  ref?: string
  row?: number
  column?: number
  severity: 'warning'
  overflow: Overflow
  lines: number | null
  approximate: boolean
}
export type PresentationCheck = {
  scope: string
  checked: readonly string[]
  issues: readonly (
    | LayoutIssue
    | OverlapIssue
    | { code: 'STRUCTURE'; severity: string; message: string; origin: 'unknown' }
  )[]
  unchecked: readonly string[]
}
export type TextMeasurement = {
  width: number | null
  height: number | null
  requiredHeight: number | null
  lines: number | null
  fits: boolean | null
  overflow: Overflow | null
  approximate: boolean
  fontFallback: string[]
}

function assertIndex(
  parameter: 'row' | 'column' | 'slide' | 'paragraph',
  value: number,
  max: number
) {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    const actual = Number.isFinite(value) ? value : String(value)
    throw new DocumentError('INVALID_INDEX', { parameter, actual, min: 1, max })
  }
  return value - 1
}
const fontSize = (size: number) => {
  if (!Number.isFinite(size) || size <= 0) throw new DocumentError('INVALID_FONT_SIZE')
  return size
}
const uniform = (sizes: Set<number | undefined | null>) =>
  sizes.size === 1 ? ([...sizes][0] ?? null) : null

type Canvas = { file: ppt.PresentationData; slide: ppt.SlideData }

function color(value: string): ppt.HexColor {
  return parseColor(value) as ppt.HexColor
}
const length = z.number().finite().optional()
const sides = z.strictObject({
  left: length,
  top: length,
  right: length,
  bottom: length
})
const styleSchema = z.strictObject({
  fontFamily: z.string().min(1).optional(),
  fontSize: z.number().positive().optional(),
  color: z.string().optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional()
})
function nativeTextStyle(style: TextStyle): ppt.TextFormat {
  const { data, error } = styleSchema.safeParse(style)
  if (!data || !Object.values(data).some((v) => v !== undefined))
    throw invalidOptions('INVALID_TEXT_STYLE', 'TextStyle', error)
  const { fontFamily, fontSize, color: hex, ...other } = data
  return {
    ...other,
    ...(fontFamily ? { font: fontFamily, fontEastAsian: fontFamily } : {}),
    ...(fontSize ? { size: fontSize } : {}),
    ...(hex !== undefined ? { color: color(hex) } : {})
  }
}
function alignment(value: Alignment) {
  if (!['left', 'center', 'right', 'justify', 'distribute'].includes(value))
    throw new DocumentError('INVALID_ALIGNMENT')
  return value
}
const applyStyle = Symbol()
const native = Symbol()
const applyText = Symbol()
type Span = { start: number; end: number }

function live(canvas: Canvas) {
  if (!ppt.getSlides(canvas.file).includes(canvas.slide)) throw new DocumentError('DELETED_OBJECT')
  return canvas
}

// A later add can reuse the highest removed cNvPr id. Keep a generation
// token for handles that outlive a remove or an ungroup.
const generations = new WeakMap<ppt.SlideData, Map<number, symbol>>()
function retire(slide: ppt.SlideData, id: number) {
  const map = generations.get(slide) ?? new Map<number, symbol>()
  map.set(id, Symbol())
  generations.set(slide, map)
}
// Third-party shape wrappers hold snapshots. Resolve the native ID again for
// every access, so a change through one handle is visible through all others.
export type CellBorder = { color: string; width: number } | null
export type CellBorders = {
  left?: CellBorder
  right?: CellBorder
  top?: CellBorder
  bottom?: CellBorder
}
export type Bullet = { kind: 'none' | 'number' | 'bullet'; level?: number }
export type ParagraphSpacing = { beforePt?: number; afterPt?: number; linePt?: number }
export class Element {
  setShadow(
    options: {
      color: string
      blurPt: number
      offsetPt: number
      angle: number
      opacity?: number
    } | null
  ): void {
    ppt.setShapeShadow(
      this[native].shape,
      options && {
        color: color(options.color),
        blurEmu: dimension(options.blurPt),
        offsetEmu: dimension(options.offsetPt),
        angleDeg: options.angle,
        opacity: options.opacity
      }
    )
  }

  readonly #origin: Canvas
  readonly #id: number
  readonly #generation: symbol | undefined
  constructor(canvas: Canvas, shape: ppt.SlideShapeData) {
    this.#origin = canvas
    this.#id = ppt.getShapeId(shape)
    this.#generation = generations.get(canvas.slide)?.get(this.#id)
    return sdkObject(this)
  }
  /** @internal */
  get [native]() {
    const { file, slide } = live(this.#origin)
    if (this.#generation !== generations.get(slide)?.get(this.#id))
      throw new DocumentError('DELETED_OBJECT')
    const shape = ppt.findShapeById(slide, this.#id)
    if (!shape) throw new DocumentError('DELETED_OBJECT')
    return { file, slide, shape }
  }
  get id(): string {
    return ppt.getSlidePartName(this[native].slide) + '#' + this.#id
  }
  get name(): string {
    return ppt.getShapeName(this[native].shape)
  }
  get kind(): string {
    const { shape } = this[native]
    if (ppt.isTableShape(shape)) return 'Table'
    if (ppt.isChartShape(shape)) return 'Chart'
    if (ppt.isShapeTextBox(shape)) return 'TextBox'
    return {
      group: 'Group',
      picture: 'Image',
      connector: 'Line',
      shape: 'Shape',
      graphicFrame: 'GraphicFrame'
    }[ppt.getShapeKind(shape)]
  }
  get placeholder(): Readonly<{ type: string | null; index: number | null }> | null {
    const { shape } = this[native]
    const type = ppt.getShapePlaceholderType(shape),
      index = ppt.getShapePlaceholderIdx(shape)
    return type === null && index === null ? null : Object.freeze({ type, index })
  }
  moveLayer(direction: 'front' | 'back' | 'forward' | 'backward'): void {
    const { shape } = this[native]
    switch (direction) {
      case 'front':
        return ppt.bringShapeToFront(shape)
      case 'back':
        return ppt.sendShapeToBack(shape)
      case 'forward':
        return ppt.bringShapeForward(shape)
      case 'backward':
        return ppt.sendShapeBackward(shape)
      default:
        throw new DocumentError('INVALID_DIRECTION')
    }
  }
  remove(): void {
    const { file, shape, slide } = this[native]
    const ids: number[] = []
    function collect(item: ppt.SlideShapeData) {
      ids.push(ppt.getShapeId(item))
      ppt.getGroupChildren(item).forEach(collect)
    }
    collect(shape)
    if (ppt.isChartShape(shape) || ppt.getShapeKind(shape) === 'group')
      removeWithCharts({ file, slide }, shape)
    else ppt.removeShape(shape)
    ids.forEach((id) => retire(slide, id))
  }
  ungroup(): readonly SlideElement[] {
    const { shape, slide } = this[native]
    if (ppt.getShapeKind(shape) !== 'group') throw new DocumentError('NOT_GROUP')
    const children = ppt.ungroupShapes(shape)
    retire(slide, this.#id)
    return Object.freeze(children.map((item) => element(this.#origin, item)))
  }
  get children(): readonly SlideElement[] {
    const data = this[native]
    return Object.freeze(ppt.getGroupChildren(data.shape).map((child) => element(data, child)))
  }
  get bounds(): Bounds | null {
    const { file, slide, shape } = this[native]
    return pageBounds(file, slide, shape)
  }
  #box() {
    const { file, shape } = this[native]
    const box = shapeBox(file, shape)
    if (!box) throw new DocumentError('MISSING_BOUNDS', this.id)
    return box
  }
  get x(): number {
    return points(this.#box().x)
  }
  set x(value: number) {
    ppt.setShapePosition(this[native].shape, dimension(value), this.#box().y)
  }
  get y(): number {
    return points(this.#box().y)
  }
  set y(value: number) {
    ppt.setShapePosition(this[native].shape, this.#box().x, dimension(value))
  }
  get width(): number {
    return points(this.#box().w)
  }
  set width(value: number) {
    const { file, shape } = this[native]
    resizeAxis(file, shape, 'w', value)
  }
  get height(): number {
    return points(this.#box().h)
  }
  set height(value: number) {
    const { file, shape } = this[native]
    resizeAxis(file, shape, 'h', value)
  }
  get rotation(): number {
    return ppt.getShapeRotation(this[native].shape)
  }
  set rotation(degrees: number) {
    if (!Number.isFinite(degrees)) throw new DocumentError('INVALID_ROTATION')
    ppt.setShapeRotation(this[native].shape, degrees)
  }
}

function element(canvas: Canvas, shape: ppt.SlideShapeData) {
  if (ppt.isTableShape(shape)) return new Table(canvas, shape)
  if (ppt.isChartShape(shape)) return new Chart(canvas, shape)
  if (ppt.getShapeKind(shape) === 'picture') return new Image(canvas, shape)
  if (ppt.isShapeTextBox(shape)) return new TextBox(canvas, shape)
  if (ppt.getShapeKind(shape) === 'shape') return new Shape(canvas, shape)
  return new Element(canvas, shape)
}

export class TextBox extends Element {
  get hyperlink(): string | null {
    return ppt.getShapeHyperlink(this[native].shape)
  }
  set hyperlink(value: string | null) {
    if (value !== null && !/^(https?:|mailto:)/i.test(value))
      throw new DocumentError('INVALID_LINK')
    ppt.setShapeHyperlink(this[native].shape, value)
  }

  get paragraphCount(): number {
    return ppt.getShapeParagraphCount(this[native].shape)
  }
  setBullet(options: Bullet, paragraph = 1): void {
    const shape = this[native].shape,
      index = assertIndex('paragraph', paragraph, this.paragraphCount)
    if (
      !['bullet', 'number', 'none'].includes(options.kind) ||
      (options.level !== undefined &&
        (!Number.isInteger(options.level) || options.level < 0 || options.level > 8))
    )
      throw new DocumentError('INVALID_BULLET')
    ppt.setParagraphBullet(shape, index, options.kind)
    if (options.level !== undefined) ppt.setParagraphLevel(shape, index, options.level)
  }
  setParagraphSpacing(paragraph: number, spacing: ParagraphSpacing): void {
    const index = assertIndex('paragraph', paragraph, this.paragraphCount),
      shape = this[native].shape
    if (!Object.values(spacing).every((n) => Number.isFinite(n) && n >= 0))
      throw new DocumentError('INVALID_SPACING')
    ppt.setParagraphSpacing(shape, index, {
      beforePts: spacing.beforePt,
      afterPts: spacing.afterPt
    })
    if (spacing.linePt !== undefined)
      ppt.setParagraphLineSpacing(shape, index, { kind: 'pts', value: spacing.linePt })
  }

  get text(): string {
    return ppt.getShapeText(this[native].shape)
  }
  set text(value: string) {
    if (typeof value !== 'string') throw new DocumentError('INVALID_TEXT')
    this[applyText](value)
  }
  /** @internal */
  [applyText](value: string, range?: Span): void {
    ppt.setShapeText(this[native].shape, value, { preserveFormatting: true, range })
  }

  setTextStyle(style: TextStyle): void {
    this[applyStyle](style)
  }
  /** @internal */
  [applyStyle](style: TextStyle, range?: Span): void {
    ppt.setShapeTextFormat(this[native].shape, nativeTextStyle(style), { range })
  }
  setAlignment(value: Alignment): void {
    ppt.setShapeAlignment(this[native].shape, alignment(value))
  }
  setMargins(margins: Margins): void {
    const { data, error } = sides.safeParse(margins)
    if (!data) throw invalidOptions('INVALID_MARGINS', 'Margins', error)
    const emu: Partial<Record<keyof Margins, ppt.Emu>> = {}
    for (const key of Object.keys(data) as (keyof Margins)[]) {
      const value = data[key]
      if (value !== undefined) emu[key] = dimension(value)
    }
    if (!Object.keys(emu).length) throw invalidOptions('INVALID_MARGINS', 'Margins')
    ppt.setShapeTextMargins(this[native].shape, emu)
  }
  /** @api 单位为 pt。混合字号返回 null，写入正数统一整个文本框的字号。 */
  get fontSize(): number | null {
    const sizes = new Set<number | null | undefined>()
    const { file, shape } = this[native]
    for (let p = 0; p < ppt.getShapeParagraphCount(shape); p++)
      for (let r = 0; r < ppt.getShapeRunCount(shape, p); r++)
        sizes.add(ppt.getShapeRunFormatEffective(file, shape, p, r).size)
    return uniform(sizes)
  }
  set fontSize(value: number) {
    ppt.setShapeTextFormat(this[native].shape, { size: fontSize(value) })
  }
  async measure(): Promise<TextMeasurement> {
    const { measure } = await import('./layout')
    const { file, slide, shape } = this[native]
    return measure(file, slide, shape)
  }
}

export class Shape extends TextBox {
  setGradient(colors: readonly string[], angle = 90): void {
    if (colors.length < 2 || !Number.isFinite(angle)) throw new DocumentError('INVALID_GRADIENT')
    ppt.setShapeGradientFill(this[native].shape, {
      angleDeg: angle,
      stops: colors.map((v, i) => ({ offset: i / (colors.length - 1), color: color(v) }))
    })
  }

  get preset(): string | null {
    return ppt.getShapePreset(this[native].shape)
  }
  get fill(): string | null {
    return ppt.getShapeFillColor(this[native].shape)
  }
  set fill(value: string) {
    ppt.setShapeFill(this[native].shape, color(value))
  }
  setPath(path: string): void {
    ppt.setShapeCustomGeometry(this[native].shape, vectorPath(path).geometry)
  }
  setStroke(stroke: string | null, width: number = 1): void {
    if (!Number.isFinite(width) || width < 0) throw new DocumentError('INVALID_BOUNDS')
    const value = stroke === null ? null : color(stroke)
    if (value === null || width === 0) ppt.setShapeNoStroke(this[native].shape)
    else
      ppt.setShapeStroke(this[native].shape, {
        color: value,
        widthEmu: dimension(width, true)
      })
  }
}

export class Image extends Element {
  get opacity(): number {
    return ppt.getShapeImageOpacity(this[native].shape) ?? 1
  }
  set opacity(value: number) {
    if (!Number.isFinite(value) || value < 0 || value > 1)
      throw new DocumentError('INVALID_OPACITY')
    ppt.setShapeImageOpacity(this[native].shape, value)
  }
  get crop(): ImageCrop | null {
    const crop = ppt.getShapeImageCrop(this[native].shape)
    return crop ? Object.freeze(crop) : null
  }
  set crop(value: ImageCrop | null) {
    const parsed = sides.nullable().safeParse(value)
    if (!parsed.success) throw invalidOptions('INVALID_CROP', 'ImageCrop', parsed.error)
    ppt.setShapeImageCrop(this[native].shape, parsed.data)
  }
  replace(bytes: Uint8Array): void {
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw new DocumentError('INVALID_IMAGE')
    ppt.setShapeImage(this[native].shape, bytes)
  }
}

export class ChartSeries {
  readonly #source: () => ChartSource
  readonly #index: number
  constructor(source: () => ChartSource, index: number) {
    this.#source = source
    this.#index = index
    return sdkObject(this)
  }
  get name(): string {
    return readChart(this.#source().shape).series[this.#index].name
  }
  get color(): string | null {
    return readChart(this.#source().shape).series[this.#index].color ?? null
  }
  set color(value: string) {
    if (typeof value !== 'string') throw new DocumentError('INVALID_COLOR')
    setSeriesColor(this.#source(), this.#index, value)
  }
  get pointColors(): readonly (string | null)[] {
    const series = readChart(this.#source().shape).series[this.#index]
    return Object.freeze(series.values.map((_, i) => series.pointColors?.[i] ?? null))
  }
  set pointColors(value: readonly (string | null)[]) {
    if (!Array.isArray(value)) throw new DocumentError('INVALID_COLOR')
    setSeriesColor(this.#source(), this.#index, value)
  }
  get values(): readonly (number | null)[] {
    return Object.freeze([...readChart(this.#source().shape).series[this.#index].values])
  }
  set values(values: readonly (number | null)[]) {
    updateChart(this.#source().shape, { index: this.#index, values })
  }
}

export class Chart extends Element {
  get title(): string | null {
    return readChart(this[native].shape).title ?? null
  }
  set title(value: string | null) {
    setChartTitle(this[native], value)
  }
  get chartType(): string {
    return readChart(this[native].shape).kind
  }
  get categories(): readonly string[] {
    return Object.freeze([...readChart(this[native].shape).categories])
  }
  set categories(categories: readonly string[]) {
    updateChart(this[native].shape, { categories })
  }
  get series(): readonly ChartSeries[] {
    return Object.freeze(
      readChart(this[native].shape).series.map(
        (_, index) => new ChartSeries(() => this[native], index)
      )
    )
  }
}

export class TableCell {
  setBorders(options: CellBorders): void {
    const sides: Parameters<typeof ppt.setTableCellBorders>[1] = {}
    for (const key of ['top', 'right', 'bottom', 'left'] as const) {
      const side = options[key]
      if (side !== undefined)
        sides[key] = side && { color: color(side.color), widthEmu: dimension(side.width, true) }
    }
    ppt.setTableCellBorders(this.#cell, sides)
  }
  split(): void {
    ppt.splitTableCell(this.#cell)
  }

  readonly #canvas: Canvas & { shape: ppt.SlideShapeData }
  readonly #row: number
  readonly #column: number
  constructor(canvas: Canvas & { shape: ppt.SlideShapeData }, row: number, column: number) {
    this.#canvas = canvas
    const { rows, cols } = ppt.getTableDimensions(this.#canvas.shape)
    this.#row = assertIndex('row', row, rows)
    this.#column = assertIndex('column', column, cols)
    return sdkObject(this)
  }

  get #shape() {
    live(this.#canvas)
    const shape = ppt.findShapeById(this.#canvas.slide, ppt.getShapeId(this.#canvas.shape))
    if (!shape) throw new DocumentError('DELETED_OBJECT')
    return shape
  }
  get #cell() {
    return ppt.getTableCell(this.#shape, this.#row, this.#column)
  }
  get text(): string {
    return ppt.getTableCellText(this.#cell)
  }
  set text(value: string) {
    if (typeof value !== 'string') throw new DocumentError('INVALID_TEXT')
    this[applyText](value)
  }
  /** @internal */
  [applyText](value: string, range?: Span): void {
    ppt.setTableCellText(this.#cell, value, { preserveFormatting: true, range })
  }

  get fill(): string | null {
    return ppt.getTableCellFill(this.#cell)
  }
  set fill(value: string) {
    ppt.setTableCellFill(this.#cell, color(value))
  }
  setTextStyle(style: TextStyle): void {
    this[applyStyle](style)
  }
  /** @internal */
  [applyStyle](style: TextStyle, range?: Span): void {
    ppt.setTableCellTextFormat(this.#cell, nativeTextStyle(style), { range })
  }
  setAlignment(value: Alignment): void {
    ppt.setTableCellAlignment(this.#cell, alignment(value))
  }
  get fontSize(): number | null {
    const sizes = new Set<number | null | undefined>()
    ppt.getTableCellParagraphs(this.#cell).forEach((p, index) => {
      let run = 0
      for (const element of p.elements) {
        if (element.kind === 'r')
          sizes.add(
            ppt.getTableCellRunFormatEffective(this.#canvas.file, this.#cell, index, run++).size
          )
      }
    })
    return uniform(sizes)
  }
  set fontSize(value: number) {
    ppt.setTableCellTextFormat(this.#cell, { size: fontSize(value) })
  }

  /** @api 长度单位为 pt。fits 为 null 表示无法可靠判断，approximate 为 true 表示估算。 */
  async measure(): Promise<TextMeasurement> {
    const { measure } = await import('./layout')
    const { row, col } = ppt.getTableCellPosition(this.#cell)
    return measure(this.#canvas.file, this.#canvas.slide, this.#shape, row + ',' + col)
  }
}

function syncTableSize(table: Table) {
  const { file, shape } = table[native]
  const box = shapeBox(file, shape)
  if (box) ppt.setShapeSize(shape, box.w, box.h)
}

/**
 * @api 表格行号和列号从 1 开始。宽高单位为 pt。
 * @apiFor cell setColumnWidth setRowHeight
 */
export class Table extends Element {
  merge(top: number, left: number, bottom: number, right: number): void {
    this.cell(top, left)
    this.cell(bottom, right)
    if (bottom < top || right < left) throw new DocumentError('INVALID_RANGE')
    ppt.mergeTableCells(
      this[native].shape,
      { row: top - 1, col: left - 1, rowSpan: bottom - top + 1, colSpan: right - left + 1 },
      { coveredText: 'append' }
    )
  }
  insertRow(row: number): void {
    ppt.insertTableRow(this[native].shape, assertIndex('row', row, this.rowCount + 1))
    syncTableSize(this)
  }
  insertColumn(column: number): void {
    ppt.insertTableColumn(this[native].shape, assertIndex('column', column, this.columnCount + 1))
    syncTableSize(this)
  }
  deleteRow(row: number): void {
    if (this.rowCount === 1) throw new DocumentError('EMPTY_TABLE')
    ppt.removeTableRow(this[native].shape, assertIndex('row', row, this.rowCount))
    syncTableSize(this)
  }
  deleteColumn(column: number): void {
    if (this.columnCount === 1) throw new DocumentError('EMPTY_TABLE')
    ppt.removeTableColumn(this[native].shape, assertIndex('column', column, this.columnCount))
    syncTableSize(this)
  }

  get rowCount(): number {
    return ppt.getTableDimensions(this[native].shape).rows
  }
  get columnCount(): number {
    return ppt.getTableDimensions(this[native].shape).cols
  }
  cell(row: number, column: number): TableCell {
    return new TableCell(this[native], row, column)
  }
  setColumnWidth(column: number, width: number): void {
    this.cell(1, column)
    ppt.setTableColumnWidth(this[native].shape, column - 1, dimension(width, true))
    syncTableSize(this)
  }
  setRowHeight(row: number, height: number): void {
    this.cell(row, 1)
    ppt.setTableRowHeight(this[native].shape, row - 1, dimension(height, true))
    syncTableSize(this)
  }
}

export class TextRange {
  readonly #owner: TextBox | TableCell
  readonly #start: number
  #end: number
  #snapshot: string
  constructor(owner: TextBox | TableCell, snapshot: string, start: number, end: number) {
    this.#owner = owner
    this.#start = start
    this.#end = end
    this.#snapshot = snapshot
    return sdkObject(this)
  }
  get text(): string {
    if (this.#owner.text !== this.#snapshot) throw new DocumentError('STALE_RANGE')
    return this.#snapshot.slice(this.#start, this.#end)
  }
  setTextStyle(style: TextStyle): void {
    if (this.#owner.text !== this.#snapshot) throw new DocumentError('STALE_RANGE')
    this.#owner[applyStyle](style, { start: this.#start, end: this.#end })
  }
  replace(text: string): void {
    if (typeof text !== 'string') throw new DocumentError('INVALID_TEXT')
    if (this.text === text) return
    const next = this.#snapshot.slice(0, this.#start) + text + this.#snapshot.slice(this.#end)
    this.#owner[applyText](text, { start: this.#start, end: this.#end })
    if (this.#owner.text !== next) throw new DocumentError('REPLACE_FAILED')
    this.#end = this.#start + text.length
    this.#snapshot = next
  }
}

export class TextMatches {
  readonly #ranges: readonly TextRange[]
  constructor(ranges: TextRange[]) {
    this.#ranges = Object.freeze(ranges)
    return sdkObject(this)
  }
  get length(): number {
    return this.#ranges.length
  }
  all(): readonly TextRange[] {
    return this.#ranges
  }
  first(): TextRange {
    if (!this.length) throw new DocumentError('NO_MATCH')
    return this.#ranges[0]
  }
  one(): TextRange {
    if (this.length > 1)
      throw new DocumentError('AMBIGUOUS_MATCH', {
        count: this.length,
        relatedApi: 'TextMatches.all'
      })
    return this.first()
  }
}

export class Slide {
  /** @internal */
  get [native]() {
    return this.#canvas
  }
  addMedia(
    kind: 'audio' | 'video',
    bytes: Uint8Array,
    bounds: Bounds,
    poster?: Uint8Array
  ): Element {
    if (!['audio', 'video'].includes(kind) || !bytes.length)
      throw new DocumentError('INVALID_MEDIA')
    const canvas = this.#canvas
    return new Element(
      canvas,
      ppt.addSlideMedia(canvas.slide, { kind, data: bytes, poster, ...nativeBounds(bounds) })
    )
  }

  readonly #origin: Canvas
  constructor(file: ppt.PresentationData, slide: ppt.SlideData) {
    this.#origin = { file, slide }
    return sdkObject(this)
  }
  get #canvas() {
    return live(this.#origin)
  }
  get id(): string {
    return ppt.getSlidePartName(this.#canvas.slide)
  }
  get inheritedElements(): readonly InheritedElement[] {
    const { file, slide } = this.#canvas
    return inheritedElements(file, slide)
  }
  get layoutId(): string | null {
    const layout = ppt.getSlideLayout(this.#canvas.slide)
    return layout ? ppt.getSlideLayoutPartName(layout) : null
  }
  setLayout(id: string): void {
    const { file, slide } = this.#canvas
    const layout = ppt.getSlideLayouts(file).find((l) => ppt.getSlideLayoutPartName(l) === id)
    if (!layout) throw new DocumentError('LAYOUT_NOT_FOUND')
    ppt.setSlideLayout(slide, layout)
  }
  group(items: readonly SlideElement[], name?: string): Element {
    const canvas = this.#canvas
    if (
      !Array.isArray(items) ||
      items.length < 2 ||
      (name !== undefined && typeof name !== 'string')
    )
      throw new DocumentError('INVALID_GROUP')
    const shapes = items.map((item) => {
      if (!(item instanceof Element) || item[native].slide !== canvas.slide)
        throw new DocumentError('INVALID_GROUP')
      return item[native].shape
    })
    if (new Set(shapes.map(ppt.getShapeId)).size !== shapes.length)
      throw new DocumentError('INVALID_GROUP')
    return new Element(canvas, ppt.groupShapes(shapes, { name }))
  }
  addLine(from: Point, to: Point, stroke: string, width: number): Element {
    const canvas = this.#canvas
    if (!from || !to || (from.x === to.x && from.y === to.y))
      throw new DocumentError('INVALID_BOUNDS')
    const point = (p: Point) => ({ x: dimension(p.x), y: dimension(p.y) })
    return new Element(
      canvas,
      ppt.addSlideLine(canvas.slide, {
        from: point(from),
        to: point(to),
        color: color(stroke),
        widthEmu: dimension(width, true)
      })
    )
  }
  setBackground(fill: string, opacity: number = 1): void {
    if (!Number.isFinite(opacity) || opacity < 0 || opacity > 1)
      throw new DocumentError('INVALID_OPACITY')
    ppt.setSlideBackground(this.#canvas.slide, color(fill), opacity)
  }
  get notes(): string | null {
    return ppt.getSlideNotes(this.#canvas.slide)
  }
  set notes(value: string) {
    if (typeof value !== 'string') throw new DocumentError('INVALID_TEXT')
    ppt.setSlideNotes(this.#canvas.slide, value, { preserveFormatting: true })
  }
  get elements(): readonly SlideElement[] {
    const data = this.#canvas
    return Object.freeze(ppt.getSlideShapes(data.slide).map((shape) => element(data, shape)))
  }
  find(text: string): TextMatches {
    if (typeof text !== 'string' || !text) throw new DocumentError('INVALID_TEXT')
    const ranges: TextRange[] = []
    const scan = (owner: TextBox | TableCell) => {
      const value = owner.text
      for (
        let start = value.indexOf(text);
        start >= 0;
        start = value.indexOf(text, start + text.length)
      )
        ranges.push(new TextRange(owner, value, start, start + text.length))
    }
    for (const item of this.elements) {
      if (item instanceof TextBox) scan(item)
      if (item instanceof Table) {
        const rows = item.rowCount,
          cols = item.columnCount
        for (let row = 1; row <= rows; row++)
          for (let col = 1; col <= cols; col++) scan(item.cell(row, col))
      }
    }
    return new TextMatches(ranges)
  }
  get charts(): readonly Chart[] {
    const canvas = this.#canvas
    return Object.freeze(
      ppt.getSlideCharts(canvas.slide).map(({ shape }) => new Chart(canvas, shape))
    )
  }
  get tables(): readonly Table[] {
    return Object.freeze(
      ppt.getSlideTables(this.#canvas.slide).map((shape) => new Table(this.#canvas, shape))
    )
  }

  get textBoxes(): readonly TextBox[] {
    return Object.freeze(
      ppt
        .getSlideShapes(this.#canvas.slide)
        .filter(ppt.isShapeTextBox)
        .map((shape) => new TextBox(this.#canvas, shape))
    )
  }

  /** @api 左上角为原点，单位为 pt，宽高须大于 0。 */
  addTextBox(text: string, bounds: Bounds): TextBox {
    if (typeof text !== 'string') throw new DocumentError('INVALID_TEXT')
    const canvas = this.#canvas
    return new TextBox(canvas, ppt.addSlideTextBox(canvas.slide, { text, ...nativeBounds(bounds) }))
  }

  addShape(options: ShapeOptions): Shape {
    if (
      !options ||
      typeof options !== 'object' ||
      Object.keys(options).some(
        (k) => !['x', 'y', 'width', 'height', 'fill', 'preset', 'path'].includes(k)
      ) ||
      Object.hasOwn(options, 'path') === Object.hasOwn(options, 'preset')
    )
      throw new DocumentError('INVALID_SHAPE')
    const path = 'path' in options ? vectorPath(options.path) : null
    const preset = 'preset' in options ? options.preset : 'rect'
    const bounds = nativeBounds({
      x: options.x,
      y: options.y,
      width: options.width ?? path?.width ?? 0,
      height: options.height ?? path?.height ?? 0
    })
    if (typeof preset !== 'string' || !ppt.getPresetGeometry(preset, bounds))
      throw new DocumentError('INVALID_PRESET', {
        parameter: 'preset',
        expected: 'DrawingML ST_ShapeType',
        candidates: ['rect', 'roundRect', 'ellipse', 'triangle', 'diamond', 'rightArrow']
      })
    const fill = options.fill === undefined ? undefined : color(options.fill)
    const canvas = this.#canvas
    const shape = ppt.addSlideShape(canvas.slide, { ...bounds, preset })
    if (path) ppt.setShapeCustomGeometry(shape, path.geometry)
    if (fill) ppt.setShapeFill(shape, fill)
    return new Shape(canvas, shape)
  }
  addImage(bytes: Uint8Array, bounds: Bounds): Image {
    if (!(bytes instanceof Uint8Array) || !bytes.length) throw new DocumentError('INVALID_IMAGE')
    const canvas = this.#canvas
    return new Image(canvas, ppt.addSlideImage(canvas.slide, bytes, nativeBounds(bounds)))
  }
  addChart(data: ChartData, bounds: Bounds): Chart {
    const canvas = this.#canvas
    return new Chart(
      canvas,
      ppt.addSlideChart(canvas.slide, { ...nativeBounds(bounds), spec: chartSpec(data) })
    )
  }
  addTable(rows: readonly (readonly string[])[], bounds: Bounds): Table {
    if (
      !Array.isArray(rows) ||
      !rows.length ||
      !Array.isArray(rows[0]) ||
      !rows[0].length ||
      Array.from(rows).some(
        (row) =>
          !Array.isArray(row) ||
          row.length !== rows[0].length ||
          Array.from(row).some((v) => typeof v !== 'string')
      )
    )
      throw new DocumentError('INVALID_TABLE')
    const canvas = this.#canvas
    return new Table(canvas, ppt.addSlideTable(canvas.slide, { ...nativeBounds(bounds), rows }))
  }

  moveTo(index: number): void {
    const { file, slide } = this.#canvas
    const to = assertIndex('slide', index, ppt.getSlides(file).length)
    ppt.moveSlide(file, slide, to)
  }
  remove(): void {
    const { file, slide } = this.#canvas
    removeWithCharts({ file, slide })
  }

  duplicate(): Slide {
    const { file, slide } = this.#canvas
    return new Slide(file, ppt.duplicateSlide(file, slide))
  }

  async render(): Promise<{ path: string; width: number; height: number }> {
    const { preview } = await import('./layout')
    return preview(this.#canvas.file, this.#canvas.slide, await previewPath())
  }
}

export class SlideCollection {
  copy(source: Slide): Slide {
    const { file, slide } = source[native]
    const target =
      file === this.#file ? ppt.duplicateSlide(file, slide) : ppt.importSlide(this.#file, slide)
    return new Slide(this.#file, target)
  }

  readonly #file: ppt.PresentationData
  constructor(file: ppt.PresentationData) {
    this.#file = file
    return sdkObject(this)
  }

  get length(): number {
    return ppt.getSlides(this.#file).length
  }

  /** @api 幻灯片序号从 1 开始。 */
  get(index: number): Slide {
    const slides = ppt.getSlides(this.#file)
    const slide = slides[assertIndex('slide', index, slides.length)]
    return new Slide(this.#file, slide)
  }

  *[Symbol.iterator](): IterableIterator<Slide> {
    for (const slide of ppt.getSlides(this.#file).slice()) yield new Slide(this.#file, slide)
  }

  add(): Slide {
    return new Slide(this.#file, ppt.addBlankSlide(this.#file))
  }
}

export class Presentation {
  readonly #file: ppt.PresentationData
  readonly #binding: FileBinding
  #original: Map<string, ppt.SlideData>
  #handles = new Map<ppt.SlideData, Map<number, symbol>>()
  readonly #initial: Map<ppt.SlideData, string | null>
  readonly #readBaseline: () => Promise<Buffer | null>
  #baseline?: ReturnType<typeof import('./diagnostics').baseline>
  private constructor(file: ppt.PresentationData, binding: FileBinding) {
    this.#file = file
    this.#binding = binding
    this.#original = this.#identities()
    this.#initial = new Map(ppt.getSlides(file).map((slide) => [slide, ppt.getSlideTitle(slide)]))
    this.#readBaseline = binding.snapshot()
    return sdkObject(this)
  }

  static create(size?: { width: number; height: number }): Presentation {
    const file = ppt.createPresentation()
    if (size !== undefined) {
      if (!size || Object.keys(size).some((k) => !['width', 'height'].includes(k)))
        throw new DocumentError('INVALID_BOUNDS')
      ppt.setSlideSize(file, {
        width: dimension(size.width, true),
        height: dimension(size.height, true)
      })
    }
    return new Presentation(file, new FileBinding('.pptx'))
  }

  static open(path: string): Promise<Presentation> {
    return opened(Presentation.prototype, Presentation.#load(path))
  }
  static async #load(path: string): Promise<Presentation> {
    const { data, binding } = await openFile(path, '.pptx', (bytes) => ppt.loadPresentation(bytes))
    return new Presentation(data, binding)
  }

  get slides(): SlideCollection {
    return new SlideCollection(this.#file)
  }
  get width(): number | null {
    const size = ppt.getSlideSize(this.#file)
    return size ? points(size.width) : null
  }
  get height(): number | null {
    const size = ppt.getSlideSize(this.#file)
    return size ? points(size.height) : null
  }
  /** @internal */
  pageRef(index: number) {
    return this.#binding.ref(this.slides.get(index).id)
  }
  get theme(): Readonly<Theme> | null {
    const theme = ppt.getPresentationTheme(this.#file)
    return theme ? Object.freeze({ ...theme }) : null
  }
  setTheme(theme: Partial<Theme>): void {
    const current = this.theme
    if (!current || !theme || !Object.keys(theme).length) throw new DocumentError('INVALID_THEME')
    const normalized = { ...theme }
    for (const [name, value] of Object.entries(theme)) {
      if (!Object.hasOwn(current, name) || typeof value !== 'string' || !value.trim())
        throw new DocumentError('INVALID_THEME')
      if (name !== 'name') normalized[name as keyof Theme] = color(value)
    }
    ppt.setPresentationTheme(this.#file, normalized)
  }
  get layouts(): readonly SlideLayout[] {
    return Object.freeze(
      ppt.getSlideLayouts(this.#file).map((l) =>
        Object.freeze({
          id: ppt.getSlideLayoutPartName(l),
          name: ppt.getSlideLayoutName(l),
          master: ppt.getSlideMasterPartName(l),
          placeholders: Object.freeze(
            ppt
              .getSlideLayoutPlaceholders(l)
              .map((p) => Object.freeze({ name: p.name, type: p.type, index: p.idx }))
          )
        })
      )
    )
  }
  #identities() {
    this.#handles = new Map(
      ppt.getSlides(this.#file).map((slide) => [slide, new Map(generations.get(slide))])
    )
    return new Map(ppt.getSlides(this.#file).map((slide) => [ppt.getSlidePartName(slide), slide]))
  }

  get(ref: string): Slide | SlideElement {
    const key = this.#binding.resolve(ref)
    const part = key.split('#')[0]
    const original = this.#original.get(part)
    if (!original || ppt.findSlideByPartName(this.#file, part) !== original)
      throw new DocumentError('STALE_REF')
    const slide = new Slide(this.#file, original)
    if (key === part) return slide
    const id = Number(key.split('#')[1])
    if (this.#handles.get(original)?.get(id) !== generations.get(original)?.get(id))
      throw new DocumentError('STALE_REF')
    const matches = slide.elements.filter((item) => item.id === key)
    if (matches.length !== 1) throw new DocumentError('STALE_REF')
    return matches[0]
  }

  /** @internal */
  version() {
    return this.#binding.version()
  }

  /** @internal */
  inspect(ref?: string, offset = 0) {
    if (ref) {
      const obj = this.get(ref)
      const describe = (item: Element, full = false) => {
        const data = {
          type: item.kind,
          id: item.id,
          name: item.name,
          ref: this.#binding.ref(item.id),
          bounds: item.bounds
        }
        if (item instanceof Chart) {
          const chart = ppt.getShapeChartSpec(item[native].shape)
          if (!chart) return { ...data, chartType: 'unsupported' }
          const { kind: chartType, categories, series } = chart
          return full
            ? {
                ...data,
                chartType,
                title: chart.title ?? null,
                categories,
                series: series.map((s) => ({
                  name: s.name,
                  values: s.values,
                  color: s.color,
                  pointColors: s.pointColors
                }))
              }
            : { ...data, chartType, categoryCount: categories.length, seriesCount: series.length }
        }
        if (item instanceof TextBox)
          return {
            ...data,
            text: full ? item.text : item.text.slice(0, 180),
            fontSize: item.fontSize
          }
        if (item instanceof Table)
          return { ...data, rows: item.rowCount, columns: item.columnCount }
        if (item.kind === 'Group')
          return { ...data, children: item.children.map((child) => child.id) }
        return data
      }
      if (obj instanceof Element) return describe(obj, true)
      return {
        type: 'Slide',
        id: obj.id,
        ref,
        inheritedElements: obj.inheritedElements,
        elements: obj.elements.map((item) => describe(item))
      }
    }
    const slides = ppt.getSlides(this.#file)
    return {
      type: 'Presentation',
      width: this.width,
      height: this.height,
      slides: slides.length,
      items: slides.slice(offset, offset + 40).map((slide, i) => {
        // The flat list already includes group children. Count each picture once.
        const shapes = ppt.getSlideShapes(slide)
        const content = shapes.filter((shape) => ppt.getShapeKind(shape) !== 'group')
        const images = content.filter((shape) => ppt.getShapeKind(shape) === 'picture').length
        const contentType = !content.length
          ? 'empty'
          : !images
            ? 'native'
            : images === content.length
              ? 'image-only'
              : 'mixed'
        const id = ppt.getSlidePartName(slide)
        return {
          type: 'Slide',
          id,
          ref: this.#binding.ref(id),
          index: offset + i + 1,
          contentType,
          images,
          text: shapes
            .map((shape) => ppt.getShapeText(shape).trim())
            .filter(Boolean)
            .join(' ')
            .slice(0, 120),
          elements: shapes.length,
          tables: ppt.getSlideTables(slide).length,
          charts: ppt.getSlideCharts(slide).length
        }
      })
    }
  }

  async check(ref?: string): Promise<PresentationCheck> {
    const { baseline, scan } = await import('./diagnostics')
    const scope = ref ? this.get(ref).id : undefined
    const { overflows, unchecked } = scan(this.#file, scope)
    const issues: PresentationCheck['issues'][number][] = ppt
      .validatePresentation(this.#file)
      .map(({ severity, message }) => ({ code: 'STRUCTURE', severity, message, origin: 'unknown' }))
    if (overflows.size && this.#initial.size) this.#baseline ??= baseline(this.#readBaseline)
    const before = await this.#baseline
    for (const [key, problem] of overflows) {
      const part = problem.id.split('#')[0]
      const slide = ppt.findSlideByPartName(this.#file, part)
      const existingSlide = slide && this.#initial.has(slide)
      const known =
        before &&
        ![part, problem.id, key].some((id) => before.unchecked.has(id)) &&
        !(problem.code === 'POSSIBLE_OVERLAP' && before.unchecked.has(part + ':inherited'))
      const origin = !existingSlide
        ? 'new'
        : !known
          ? 'unknown'
          : before.existing.has(key)
            ? 'existing'
            : 'new'
      const saved = slide && this.#original.get(part) === slide
      issues.push({ ...problem, origin, ref: saved ? this.#binding.ref(problem.id) : undefined })
    }
    return {
      scope: scope ?? 'presentation',
      checked: [
        'structure',
        'pageBounds',
        'textBoxes',
        'tableCells',
        'inheritedOverlap',
        'tableOverlap'
      ],
      issues,
      unchecked: [...unchecked]
    }
  }

  async #serialize(): Promise<Uint8Array> {
    const issue = ppt.validatePresentation(this.#file).find((issue) => issue.severity === 'error')
    if (issue) throw new DocumentError('INVALID_DOCUMENT', issue.message)
    return savePresentation(this.#file, this.#initial)
  }

  async save(): Promise<void> {
    await this.#binding.save(() => this.#serialize())
    this.#original = this.#identities()
  }
  async saveAs(path: string): Promise<void> {
    await this.#binding.save(() => this.#serialize(), path)
    this.#original = this.#identities()
  }
}
