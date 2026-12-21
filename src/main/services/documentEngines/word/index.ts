import { extname } from 'node:path'
import { extractLegacyDocBody, splitLegacyDocParagraphs } from '../../ingestion/legacyDocReader'
import {
  opened,
  DocumentError,
  FileBinding,
  openFile,
  renderWordPreview,
  sdkObject
} from '../runtime/file'
import {
  WordPackage,
  wordType,
  W,
  W14,
  R,
  add,
  appendText,
  appendTable,
  all,
  ancestor,
  attr,
  children,
  first,
  remove,
  prop,
  put
} from './package'
import {
  appendParagraphText,
  content,
  editable,
  format,
  formatProperties,
  isolate,
  paragraphNodes,
  replace,
  setParagraphStyle,
  textStyle
} from './text'
import * as annotations from './annotations'
import * as pictures from './images'
import * as forms from './forms'
import * as embedded from './attachments'
import * as design from './layout'
import * as layout from './sections'

export type ControlOptions = {
  tag: string
  kind: 'text' | 'date' | 'checkbox' | 'dropdown'
  choices?: string[]
  value?: string | boolean
}
export type ParagraphLayout = {
  align?: 'left' | 'center' | 'right' | 'both'
  beforePt?: number
  afterPt?: number
  lineSpacing?: number
  leftPt?: number
  rightPt?: number
  firstLinePt?: number
  hangingPt?: number
  keepLines?: boolean
  keepNext?: boolean
  pageBreakBefore?: boolean
}
export type Border =
  | false
  | { color?: string; widthPt?: number; style?: 'single' | 'double' | 'dotted' | 'dashed' }
export type CellLayout = {
  fill?: string
  vertical?: 'top' | 'center' | 'bottom'
  paddingPt?: number
  borders?: { top?: Border; left?: Border; bottom?: Border; right?: Border }
}
export type RowLayout = { heightPt?: number; repeatHeader?: boolean; keepTogether?: boolean }
export type TextStyle = {
  strike?: boolean
  vertical?: 'baseline' | 'superscript' | 'subscript'
  highlight?:
    | 'yellow'
    | 'green'
    | 'red'
    | 'cyan'
    | 'magenta'
    | 'blue'
    | 'darkBlue'
    | 'darkCyan'
    | 'darkGreen'
    | 'darkMagenta'
    | 'darkRed'
    | 'darkYellow'
    | 'darkGray'
    | 'lightGray'
    | 'black'
    | 'white'
    | 'none'
  bold?: boolean
  italic?: boolean
  underline?: boolean
  fontSize?: number
  fontFamily?: string
  color?: string
}
export type CommentInfo = {
  id: string
  author: string
  text: string
  anchor: string | null
  parentId: string | null
  resolved: boolean
}
export type RevisionInfo = {
  id: string
  kind: 'insert' | 'delete' | 'move' | 'text_format' | 'paragraph_format'
  author: string
  text: string
  context: string
}
export type BandType = 'default' | 'first' | 'even'
export type Length = number | `${number}pt` | `${number}cm` | `${number}mm` | `${number}in`
export type PageOptions = {
  width?: Length
  height?: Length
  left?: Length
  right?: Length
  top?: Length
  bottom?: Length
  columns?: number
  columnGapPt?: number
  pageNumberFormat?: 'decimal' | 'upperRoman' | 'lowerRoman' | 'upperLetter' | 'lowerLetter'
  pageNumberStart?: number | null
  differentFirstPage?: boolean
}
export type PageSetup = {
  width?: number
  height?: number
  left?: number
  right?: number
  top?: number
  bottom?: number
  columns?: number
  columnGapPt?: number
  pageNumberFormat?: 'decimal' | 'upperRoman' | 'lowerRoman' | 'upperLetter' | 'lowerLetter'
  pageNumberStart?: number | null
  differentFirstPage?: boolean
}
const native = Symbol()
function at<T>(items: readonly T[], i: number, parameter: 'row' | 'column') {
  if (!Number.isSafeInteger(i) || i < 1 || i > items.length)
    throw new DocumentError('INVALID_INDEX', {
      parameter,
      actual: Number.isFinite(i) ? i : String(i),
      min: 1,
      max: items.length
    })
  return items[i - 1]
}
function search(doc: WordPackage, nodes: Element[], text: string) {
  if (!text || typeof text !== 'string') throw new DocumentError('INVALID_QUERY')
  const items: TextRange[] = []
  for (const node of nodes) {
    const plain = content(node).text
    for (let i = plain.indexOf(text); i >= 0; i = plain.indexOf(text, i + text.length))
      items.push(new TextRange(doc, node, plain, i, i + text.length))
  }
  return new TextMatches(items)
}
export class TextMatches {
  readonly #items: readonly TextRange[]
  constructor(items: TextRange[]) {
    this.#items = Object.freeze(items)
    return sdkObject(this)
  }
  get length(): number {
    return this.#items.length
  }
  all(): readonly TextRange[] {
    return this.#items
  }
  first(): TextRange {
    if (!this.length) throw new DocumentError('NO_MATCH')
    return this.#items[0]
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
export class TextRange {
  readonly #doc: WordPackage
  readonly #node: Element
  readonly #start: number
  #end: number
  #snapshot: string
  constructor(doc: WordPackage, p: Element, text: string, start: number, end: number) {
    this.#doc = doc
    this.#node = p
    this.#snapshot = text
    this.#start = start
    this.#end = end
    return sdkObject(this)
  }
  #check() {
    this.#doc.require(this.#node)
    if (content(this.#node).text !== this.#snapshot) throw new DocumentError('STALE_RANGE')
  }
  #edit() {
    this.#check()
    this.#doc.editNode(this.#node)
  }
  get text(): string {
    this.#check()
    return this.#snapshot.slice(this.#start, this.#end)
  }
  get start(): number {
    return this.#start
  }
  get end(): number {
    return this.#end
  }
  get paragraph(): Paragraph {
    this.#check()
    return new Paragraph(this.#doc, this.#node)
  }
  get style(): Readonly<TextStyle> {
    this.#check()
    return textStyle(this.#doc, this.#node, this.#start, this.#end, false)
  }
  get effectiveStyle(): Readonly<TextStyle> {
    this.#check()
    return textStyle(this.#doc, this.#node, this.#start, this.#end, true)
  }
  setStyle(style: TextStyle): void {
    this.#edit()
    format(this.#node, this.#start, this.#end, style)
  }
  set bold(value: boolean) {
    this.setStyle({ bold: value })
  }
  get bold(): boolean | null {
    return this.effectiveStyle.bold ?? null
  }
  replace(text: string): void {
    this.#edit()
    if (this.text === text) return
    replace(this.#node, this.#start, this.#end, text)
    this.#end = this.#start + text.length
    this.#snapshot = content(this.#node).text
  }
  replaceTracked(text: string, author: string): void {
    this.#edit()
    annotations.trackedReplace(this.#doc, this.#node, this.#start, this.#end, text, author)
    this.#end = this.#start + text.length
    this.#snapshot = content(this.#node).text
  }
  addComment(text: string, author = 'AI'): string {
    this.#edit()
    return annotations.addComment(
      this.#doc,
      text,
      author,
      undefined,
      isolate(this.#node, this.#start, this.#end)
    )
  }
}

export class Block {
  readonly #doc: WordPackage
  readonly #node: Element
  constructor(doc: WordPackage, node: Element) {
    this.#doc = doc
    this.#node = node
    return sdkObject(this)
  }
  /** @internal */
  get [native]() {
    this.#doc.require(this.#node)
    return { doc: this.#doc, node: this.#node }
  }
  get kind(): string {
    return this[native].node.localName === 'p' ? 'Paragraph' : 'Table'
  }
  get sectionIndex(): number {
    const { doc, node } = this[native]
    return layout.sectionIndex(doc, node)
  }
  get text(): string {
    return paragraphNodes(this[native].node)
      .map((p) => content(p).text)
      .join('\n')
  }
  find(text: string): TextMatches {
    const { doc, node } = this[native]
    return search(doc, paragraphNodes(node), text)
  }
  insertParagraphBefore(text: string): Paragraph {
    const { doc, node } = this[native]
    doc.editNode(node)
    const p = add(node.parentNode as Element, 'p', {}, node)
    appendText(p, text)
    return new Paragraph(doc, p)
  }
  delete(): void {
    const { doc } = this[native]
    new Body(doc).range(this, this).delete()
  }
}
export class Image {
  readonly #doc: WordPackage
  readonly #node: Element
  constructor(doc: WordPackage, node: Element) {
    this.#doc = doc
    this.#node = node
    return sdkObject(this)
  }
  setCrop(fractions: { left?: number; right?: number; top?: number; bottom?: number }): void {
    pictures.crop(this.#doc, this.#node, fractions)
  }
  setWrap(type: 'inline' | 'square' | 'topAndBottom' | 'behind' | 'front', xPt = 0, yPt = 0): void {
    pictures.wrap(this.#doc, this.#node, type, xPt, yPt)
  }
  resize(widthPt: number, heightPt: number): void {
    pictures.resize(this.#doc, this.#node, widthPt, heightPt)
  }
  delete(): void {
    pictures.erase(this.#doc, this.#node)
  }
  get name(): string | null {
    return pictures.media(this.#doc, this.#node)?.name ?? null
  }
  get alt(): string {
    return pictures.description(this.#node)
  }
  get available(): boolean {
    return !!this.name
  }
  bytes(): Uint8Array {
    const media = pictures.media(this.#doc, this.#node)
    if (!media) throw new DocumentError('MISSING_IMAGE')
    return new Uint8Array(media.bytes)
  }
  replace(bytes: Uint8Array): void {
    pictures.replaceImage(this.#doc, this.#node, bytes)
  }
  async render(): Promise<{ path: string; width: number; height: number }> {
    return pictures.renderImage(this.bytes())
  }
}

export class ContentControl {
  readonly #doc: WordPackage
  readonly #node: Element
  constructor(doc: WordPackage, node: Element) {
    this.#doc = doc
    this.#node = node
    return sdkObject(this)
  }
  #info() {
    this.#doc.require(this.#node)
    return forms.readControl(this.#node)
  }
  get tag(): string {
    return this.#info().tag
  }
  get kind(): string {
    return this.#info().kind
  }
  get choices(): readonly string[] {
    return this.#info().choices
  }
  get value(): string | boolean {
    return this.#info().value
  }
  set value(value: string | boolean) {
    this.#doc.editNode(this.#node)
    forms.fill(this.#node, value)
  }
}
export class Attachment {
  readonly #doc: WordPackage
  readonly #node: Element
  constructor(doc: WordPackage, node: Element) {
    this.#doc = doc
    this.#node = node
    return sdkObject(this)
  }
  get name(): string {
    return embedded.resolve(this.#doc, this.#node).name
  }
  bytes(): Uint8Array {
    return embedded.read(this.#doc, this.#node)
  }
  replace(bytes: Uint8Array): void {
    embedded.change(this.#doc, this.#node, bytes)
  }
  delete(): void {
    embedded.change(this.#doc, this.#node)
  }
}
export class Paragraph extends Block {
  setLayout(options: ParagraphLayout): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    design.setParagraph(node, options)
  }
  setList(id: number | null, level = 0): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    if (
      !Number.isInteger(level) ||
      level < 0 ||
      level > 8 ||
      (id !== null &&
        (!doc.has('word/numbering.xml') ||
          !children(doc.root('word/numbering.xml'), 'num').some(
            (e) => attr(e, 'numId') === String(id)
          )))
    )
      throw new DocumentError('INVALID_LIST')
    const pr = prop(node, 'pPr', true)
    remove(first(pr, 'numPr'))
    if (id === null) return
    const num = add(pr, 'numPr')
    add(num, 'ilvl', { val: level })
    add(num, 'numId', { val: id })
  }
  addBreak(type: 'line' | 'page' | 'column' = 'page'): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    if (!['line', 'page', 'column'].includes(type)) throw new DocumentError('INVALID_BREAK')
    add(add(node, 'r'), 'br', { type: type === 'line' ? 'textWrapping' : type })
  }
  endSection(type: 'nextPage' | 'continuous' | 'evenPage' | 'oddPage' = 'nextPage'): Section {
    const { doc, node } = this[native]
    return new Section(doc, layout.split(doc, node, type))
  }
  addNote(kind: 'footnote' | 'endnote', text: string): number {
    const { doc, node } = this[native]
    return annotations.addNote(doc, node, kind, text)
  }
  addBookmark(name: string): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    design.bookmark(doc, node, name)
  }
  addField(instruction: string, displayText = ''): void {
    const { doc, node } = this[native]
    if (
      !/^(?:TOC|SEQ|REF|PAGEREF|NUMPAGES|PAGE|DATE|STYLEREF|SECTIONPAGES)(?:\s|$)/i.test(
        instruction
      )
    )
      throw new DocumentError('INVALID_FIELD')
    doc.editNode(node)
    design.field(node, instruction, displayText)
  }
  addHyperlink(text: string, target: string): void {
    const { doc, node } = this[native]
    if (!/^(https?:\/\/|mailto:|#).+/i.test(target)) throw new DocumentError('INVALID_LINK')
    doc.editNode(node)
    const link = add(node, 'hyperlink')
    if (target.startsWith('#')) put(link, 'anchor', target.slice(1))
    else link.setAttributeNS(R, 'r:id', doc.link(target))
    const r = appendText(link, text),
      style = prop(r, 'rPr', true)
    add(style, 'color', { val: '0563C1' })
    add(style, 'u', { val: 'single' })
  }
  addControl(options: ControlOptions): ContentControl {
    const { doc, node } = this[native]
    doc.editNode(node)
    return new ContentControl(doc, forms.createControl(doc, node, options))
  }
  async addAttachment(name: string, bytes: Uint8Array): Promise<Attachment> {
    const { doc, node } = this[native]
    doc.editNode(node)
    return new Attachment(doc, await embedded.insert(doc, node, name, bytes))
  }

  /** @api 按原生片段划分，修改文字后须重新读取。 */
  get runs(): readonly TextRange[] {
    const { doc, node } = this[native]
    const { text, pieces } = content(node)
    const runs: TextRange[] = []
    for (let i = 0; i < pieces.length; i++) {
      const { node: piece, start } = pieces[i]
      while (i + 1 < pieces.length && pieces[i + 1].node.parentNode === piece.parentNode) i++
      if (pieces[i].end > start) runs.push(new TextRange(doc, node, text, start, pieces[i].end))
    }
    return Object.freeze(runs)
  }
  get images(): readonly Image[] {
    const { doc, node } = this[native]
    return pictures.images(node).map((n) => new Image(doc, n))
  }
  addImage(bytes: Uint8Array, options: { width: number; height: number; alt?: string }): Image {
    const { doc, node } = this[native]
    return new Image(doc, pictures.appendImage(doc, node, bytes, options))
  }
  get styleId(): string | null {
    return attr(first(first(this[native].node, 'pPr'), 'pStyle'), 'val') || null
  }
  set styleId(style: string | null) {
    const { doc, node } = this[native]
    doc.editNode(node)
    setParagraphStyle(node, style)
  }
  get headingLevel(): number | null {
    const { doc, node } = this[native]
    const style = this.styleId
    const def =
      style && doc.has('word/styles.xml')
        ? children(doc.root('word/styles.xml'), 'style').find((el) => attr(el, 'styleId') === style)
        : undefined
    const lvl =
      attr(first(first(node, 'pPr'), 'outlineLvl'), 'val') ||
      attr(first(first(def, 'pPr'), 'outlineLvl'), 'val')
    if (lvl) return Number(lvl) < 9 ? Number(lvl) + 1 : null
    return (
      Number(
        /^(?:Heading|标题)\s*([1-9])$/iu.exec(attr(first(def, 'name'), 'val') || style || '')?.[1]
      ) || null
    )
  }
  set headingLevel(level: number | null) {
    if (level !== null && (!Number.isInteger(level) || level < 1 || level > 9))
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'headingLevel',
        actual: Number.isFinite(level) ? level : String(level),
        min: 1,
        max: 9
      })
    const { node, doc } = this[native]
    doc.editNode(node)
    const p = prop(node, 'pPr', true)
    put(prop(p, 'outlineLvl'), 'val', level === null ? 9 : level - 1)
  }
  range(start: number, end: number): TextRange {
    const { doc, node } = this[native]
    const text = this.text
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > text.length
    )
      throw new DocumentError('INVALID_RANGE')
    return new TextRange(doc, node, text, start, end)
  }
  appendText(text: string): TextRange {
    const { doc, node } = this[native]
    doc.editNode(node)
    const offset = this.text.length
    appendParagraphText(node, text)
    return new TextRange(doc, node, this.text, offset, this.text.length)
  }
}
export class Table extends Block {
  setColumnWidths(widthsPt: readonly number[]): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    design.widths(node, widthsPt)
  }
  setRowLayout(row: number, options: RowLayout): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    design.setRow(at(children(node, 'tr'), row, 'row'), options)
  }
  merge(top: number, left: number, bottom: number, right: number): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    design.merge(node, top, left, bottom, right)
  }
  split(row: number, column: number): void {
    const { node, doc } = this[native]
    doc.editNode(node)
    const tr = at(children(node, 'tr'), row, 'row')
    design.splitCell(node, tr, at(children(tr, 'tc'), column, 'column'))
  }
  insertColumn(column: number, values: readonly string[]): void {
    const { node, doc } = this[native]
    doc.editNode(node)
    if (!Array.isArray(values)) throw new DocumentError('INVALID_COLUMN')
    design.column(node, column, values)
  }
  deleteColumn(column: number): void {
    const { node, doc } = this[native]
    doc.editNode(node)
    design.column(node, column)
  }
  deleteRow(row: number): void {
    const { doc, node } = this[native]
    doc.editNode(node)
    if (this.rowCount === 1 || all(node, 'vMerge').length) throw new DocumentError('INVALID_ROW')
    remove(at(children(node, 'tr'), row, 'row'))
  }

  get rowCount(): number {
    return children(this[native].node, 'tr').length
  }
  get columnCount(): number {
    return (
      children(first(this[native].node, 'tblGrid') ?? this[native].node, 'gridCol').length ||
      children(children(this[native].node, 'tr')[0], 'tc').length
    )
  }
  /** @api 行号和行内实际单元格序号从 1 开始，合并单元格只计一次。 */
  cell(row: number, column: number): Cell {
    const { doc, node } = this[native]
    const tr = at(children(node, 'tr'), row, 'row')
    return new Cell(doc, at(children(tr, 'tc'), column, 'column'))
  }
  addRow(values: readonly string[]): void {
    this.insertRow(this.rowCount + 1, values)
  }
  insertRow(row: number, values: readonly string[]): void {
    const { node, doc } = this[native]
    if (
      !Number.isInteger(row) ||
      row < 1 ||
      row > this.rowCount + 1 ||
      (row <= this.rowCount && all(node, 'vMerge').length)
    )
      throw new DocumentError('INVALID_ROW')

    if (
      !Array.isArray(values) ||
      values.length !== this.columnCount ||
      values.some((v) => typeof v !== 'string')
    )
      throw new DocumentError('INVALID_ROW')
    doc.editNode(node)
    const tr = add(node, 'tr', {}, children(node, 'tr')[row - 1] ?? null)
    const columns = children(first(node, 'tblGrid') ?? node, 'gridCol')
    for (const [i, text] of values.entries()) {
      const cell = add(tr, 'tc')
      if (columns[i]) add(add(cell, 'tcPr'), 'tcW', { type: 'dxa', w: attr(columns[i], 'w') || 0 })
      appendText(add(cell, 'p'), text)
    }
  }
}
export class Cell {
  setLayout(options: CellLayout): void {
    this.#doc.editNode(this.#el)
    design.setCell(this.#el, options)
  }

  readonly #doc: WordPackage
  readonly #el: Element
  constructor(doc: WordPackage, el: Element) {
    this.#doc = doc
    this.#el = el
    return sdkObject(this)
  }
  get paragraphs(): readonly Paragraph[] {
    this.#doc.require(this.#el)
    return Object.freeze(children(this.#el, 'p').map((p) => new Paragraph(this.#doc, p)))
  }
  get text(): string {
    return this.paragraphs.map((p) => p.text).join('\n')
  }
  set text(value: string) {
    const parts = this.paragraphs
    if (parts.length !== 1 || children(this.#el, 'tbl').length)
      throw new DocumentError('UNSUPPORTED_TEXT_RANGE')
    const p = parts[0]
    if (p.text.length) p.range(0, p.text.length).replace(value)
    else p.appendText(value)
  }
}

function blocks(root: Element) {
  return children(root).filter((c) => c.namespaceURI === W && ['p', 'tbl'].includes(c.localName))
}
function wrap(doc: WordPackage, n: Element) {
  return n.localName === 'p' ? new Paragraph(doc, n) : new Table(doc, n)
}
export class Body {
  readonly #doc: WordPackage
  constructor(doc: WordPackage) {
    this.#doc = doc
    return sdkObject(this)
  }
  get blocks(): readonly (Paragraph | Table)[] {
    return Object.freeze(blocks(this.#doc.body).map((n) => wrap(this.#doc, n)))
  }
  range(from: Block, to: Block): BlockRange {
    const list = blocks(this.#doc.body)
    const i = list.indexOf(from[native].node),
      j = list.indexOf(to[native].node)
    if (i < 0 || j < i) throw new DocumentError('INVALID_BLOCK_RANGE')
    return new BlockRange(this.#doc, list.slice(i, j + 1))
  }
}
export class BlockRange {
  readonly #doc: WordPackage
  readonly #nodes: Element[]
  constructor(doc: WordPackage, nodes: Element[]) {
    this.#doc = doc
    this.#nodes = nodes
    return sdkObject(this)
  }
  get blocks(): readonly (Paragraph | Table)[] {
    this.#check()
    return Object.freeze(this.#nodes.map((n) => wrap(this.#doc, n)))
  }
  #check() {
    const all = children(this.#doc.body)
    const offset = all.indexOf(this.#nodes[0])
    if (offset < 0 || this.#nodes.some((n, i) => all[i + offset] !== n))
      throw new DocumentError('STALE_RANGE')
  }
  #edit(copy = false) {
    this.#check()
    if (this.#nodes.some((n) => all(n, 'sectPr').length))
      throw new DocumentError('SECTION_BOUNDARY')
    const marks = this.#nodes
      .flatMap((n) => all(n, '*'))
      .filter((n) =>
        /(bookmark|commentRange|moveFromRange|moveToRange)(Start|End)$/u.test(n.localName)
      )
    if (
      marks.some(
        (n) =>
          !marks.some(
            (m) =>
              m !== n &&
              attr(m, 'id') === attr(n, 'id') &&
              m.localName.replace(/Start|End/u, '') === n.localName.replace(/Start|End/u, '')
          )
      )
    )
      throw new DocumentError('SPLIT_ANCHOR')
    if (copy && marks.length) throw new DocumentError('SHARED_ANCHOR')
    this.#doc.edit()
  }
  find(text: string): TextMatches {
    this.#check()
    return search(this.#doc, this.#nodes.flatMap(paragraphNodes), text)
  }
  moveBefore(target: Block): void {
    this.#edit()
    const before = target[native].node
    if (before.parentNode !== this.#doc.body || this.#nodes.includes(before))
      throw new DocumentError('INVALID_TARGET')
    for (const node of this.#nodes) this.#doc.body.insertBefore(node, before)
  }
  duplicate(): BlockRange {
    this.#edit(true)
    const before = this.#nodes.at(-1)!.nextSibling
    const copies = this.#nodes.map((n) => n.cloneNode(true) as Element)
    for (const node of copies) {
      for (const e of [node, ...all(node, '*')])
        for (const k of ['paraId', 'textId']) e.removeAttributeNS(W14, k)
      this.#doc.body.insertBefore(node, before)
    }
    return new BlockRange(this.#doc, copies)
  }
  delete(): void {
    this.#edit()
    if (this.#nodes.some((n) => all(n, 'commentReference').length))
      throw new DocumentError('SHARED_ANCHOR')
    this.#nodes.forEach(remove)
  }
}
export class HeaderFooter {
  readonly #resolve: (edit: boolean, source?: Element) => Element | undefined
  constructor(resolve: (edit: boolean, source?: Element) => Element | undefined) {
    this.#resolve = resolve
    return sdkObject(this)
  }
  /** @internal */
  get [native]() {
    return this.#resolve(false)
  }
  get fields(): readonly string[] {
    const root = this.#resolve(false)
    if (!root) return []
    return [
      ...all(root, 'fldSimple').map((n) => attr(n, 'instr').trim()),
      ...all(root, 'instrText').map((n) => n.textContent?.trim() ?? '')
    ]
  }
  get imageCount(): number {
    const el = this.#resolve(false)
    return el ? pictures.images(el).length : 0
  }
  copyFrom(source: HeaderFooter): void {
    const el = source[native]
    if (!el) throw new DocumentError('MISSING_BAND')
    this.#resolve(true, el)
  }
  get text(): string {
    return layout.bandText(this.#resolve(false))
  }
  set text(text: string) {
    layout.writeBand(this.#resolve(true)!, text)
  }
  replace(oldText: string, newText: string): void {
    layout.replaceBand(this.#resolve(true)!, oldText, newText)
  }
  setTable(rows: readonly (readonly string[])[]): void {
    layout.writeBand(this.#resolve(true)!, rows)
  }
  addPageNumber(align: 'left' | 'center' | 'right' = 'center'): void {
    layout.pageNumber(this.#resolve(true)!, align)
  }
}
export class Section {
  readonly #doc: WordPackage
  readonly #index: number
  constructor(doc: WordPackage, index: number) {
    this.#doc = doc
    this.#index = index
    return sdkObject(this)
  }
  get page(): Readonly<PageSetup> {
    return layout.setup(this.#doc, this.#index)
  }
  setPage(options: PageOptions): void {
    layout.setSetup(this.#doc, this.#index, options)
  }
  get header(): HeaderFooter {
    return this.getHeader('default')
  }
  get footer(): HeaderFooter {
    return this.getFooter('default')
  }
  getHeader(type: BandType): HeaderFooter {
    return new HeaderFooter((edit, source) =>
      layout.band(this.#doc, this.#index, 'header', type, edit, source)
    )
  }
  getFooter(type: BandType): HeaderFooter {
    return new HeaderFooter((edit, source) =>
      layout.band(this.#doc, this.#index, 'footer', type, edit, source)
    )
  }
}
export class Document {
  readonly #doc: WordPackage
  readonly #binding: FileBinding
  #original: { node: Element; text: string }[]
  #snapshot() {
    return paragraphNodes(this.#doc.body).map((node) => ({ node, text: content(node).text }))
  }
  private constructor(doc: WordPackage, binding: FileBinding) {
    this.#doc = doc
    this.#binding = binding
    this.#original = this.#snapshot()
    return sdkObject(this)
  }
  static create(): Document {
    return new Document(new WordPackage(), new FileBinding('.docx'))
  }
  static open(path: string): Promise<Document> {
    return opened(Document.prototype, Document.#load(path))
  }
  static async #load(path: string): Promise<Document> {
    const legacy = extname(path).toLowerCase() === '.doc'
    const { binding, data } = await openFile(path, legacy ? '.doc' : '.docx', async (bytes) => {
      if (!legacy) return new WordPackage(bytes)
      const doc = new WordPackage(undefined, true)
      for (const text of splitLegacyDocParagraphs(await extractLegacyDocBody(bytes)))
        appendText(add(doc.body, 'p', {}, first(doc.body, 'sectPr') ?? null), text)
      return doc
    })
    return new Document(data, binding)
  }
  get readOnly(): boolean {
    return this.#doc.readOnly
  }
  get body(): Body {
    return new Body(this.#doc)
  }
  get paragraphs(): readonly Paragraph[] {
    return Object.freeze(paragraphNodes(this.#doc.body).map((n) => new Paragraph(this.#doc, n)))
  }
  get images(): readonly Image[] {
    return pictures.images(this.#doc.body).map((n) => new Image(this.#doc, n))
  }
  get tables(): readonly Table[] {
    return Object.freeze(all(this.#doc.body, 'tbl').map((n) => new Table(this.#doc, n)))
  }
  get controls(): readonly ContentControl[] {
    return all(this.#doc.body, 'sdt').map((n) => new ContentControl(this.#doc, n))
  }
  get attachments(): readonly Attachment[] {
    return embedded.objects(this.#doc).map((n) => new Attachment(this.#doc, n))
  }
  get paragraphStyles(): readonly { id: string; name: string }[] {
    if (!this.#doc.has('word/styles.xml')) return []
    return children(this.#doc.root('word/styles.xml'), 'style')
      .filter((n) => attr(n, 'type') === 'paragraph')
      .map((n) => ({ id: attr(n, 'styleId'), name: attr(first(n, 'name'), 'val') }))
  }
  setParagraphStyle(
    id: string,
    options: { name?: string; text?: TextStyle; layout?: ParagraphLayout }
  ): void {
    if (!id.trim() || (!options.name && !options.text && !options.layout))
      throw new DocumentError('INVALID_STYLE')
    const doc = this.#doc,
      part = 'word/styles.xml'
    doc.edit(part)
    if (!doc.has(part)) doc.register(part, wordType('styles'), R + '/styles')
    const root = doc.root(part, '<w:styles xmlns:w="' + W + '"/>')
    const current = children(root, 'style').find((e) => attr(e, 'styleId') === id)
    if (current && attr(current, 'type') !== 'paragraph') throw new DocumentError('INVALID_STYLE')
    const style = current
      ? (current.cloneNode(true) as Element)
      : root.ownerDocument!.createElementNS(W, 'w:style')
    put(style, 'styleId', id)
    put(style, 'type', 'paragraph')
    if (options.name || !current) put(prop(style, 'name', true), 'val', options.name || id)
    if (options.layout) design.setParagraph(style, options.layout)
    if (options.text) formatProperties(prop(style, 'rPr'), options.text)
    if (current) root.replaceChild(style, current)
    else root.appendChild(style)
  }
  get differentOddEvenHeaders(): boolean {
    const s = 'word/settings.xml'
    const prop = this.#doc.has(s) ? first(this.#doc.root(s), 'evenAndOddHeaders') : undefined
    return !!prop && !['0', 'false', 'off'].includes(attr(prop, 'val'))
  }
  set differentOddEvenHeaders(enabled: boolean) {
    const doc = this.#doc,
      path = 'word/settings.xml'
    doc.edit(path)
    if (!doc.has(path)) doc.register(path, wordType('settings'), R + '/settings')
    const root = doc.root(path, '<w:settings xmlns:w="' + W + '"/>')
    put(prop(root, 'evenAndOddHeaders'), 'val', enabled ? 1 : 0)
  }
  createList(kind: 'decimal' | 'bullet'): number {
    this.#doc.edit()
    return design.list(this.#doc, kind)
  }
  addSection(type: 'nextPage' | 'continuous' | 'evenPage' | 'oddPage' = 'nextPage'): Section {
    return this.addParagraph('').endSection(type)
  }
  replaceAll(text: string, replacement: string): number {
    const matches = this.find(text)
      .all()
      .map(({ paragraph, start, end }) => {
        const { node } = paragraph[native]
        editable(node, start, end)
        return { node, start, end }
      })
    this.#doc.edit()
    for (const { node, start, end } of matches.reverse()) replace(node, start, end, replacement)
    return matches.length
  }
  get sectionCount(): number {
    return layout.sections(this.#doc).length
  }
  /** @api 节序号从 1 开始。 */
  section(index: number): Section {
    if (!Number.isInteger(index) || index < 1 || index > this.sectionCount)
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'index',
        actual: index,
        min: 1,
        max: this.sectionCount
      })
    return new Section(this.#doc, index)
  }
  get comments(): readonly CommentInfo[] {
    return annotations.listComments(this.#doc)
  }
  replyToComment(id: string, text: string, author = 'AI'): string {
    return annotations.addComment(this.#doc, text, author, id)
  }
  setCommentText(id: string, text: string): void {
    annotations.editComment(this.#doc, id, text)
  }
  resolveComment(id: string, resolved = true): void {
    annotations.editComment(this.#doc, id, resolved)
  }
  deleteComment(id: string): void {
    annotations.deleteComment(this.#doc, id)
  }
  get revisions(): readonly Readonly<RevisionInfo>[] {
    return Object.freeze(
      Array.from(annotations.revisions(this.#doc).values(), (e) => Object.freeze(e.record))
    )
  }
  acceptRevision(id: string): void {
    annotations.decide(this.#doc, id, true)
  }
  rejectRevision(id: string): void {
    annotations.decide(this.#doc, id, false)
  }
  find(text: string): TextMatches {
    return search(this.#doc, paragraphNodes(this.#doc.body), text)
  }
  addParagraph(text: string): Paragraph {
    this.#doc.edit()
    if (typeof text !== 'string') throw new DocumentError('INVALID_TEXT')
    const p = add(this.#doc.body, 'p', {}, first(this.#doc.body, 'sectPr') ?? null)
    appendText(p, text)
    return new Paragraph(this.#doc, p)
  }
  addTable(rows: readonly (readonly string[])[]): Table {
    this.#doc.edit()
    return new Table(
      this.#doc,
      appendTable(this.#doc.body, rows, first(this.#doc.body, 'sectPr') ?? null)
    )
  }
  get(ref: string): Paragraph | TextRange {
    const local = this.#binding.resolve(ref)
    const match = /^p([1-9]\d*)(?:@(\d+)-(\d+))?$/.exec(local)
    const original = match ? this.#original[Number(match[1]) - 1] : undefined
    const el = original?.node
    if (match?.[2] && el && content(el).text !== original?.text)
      throw new DocumentError('STALE_REF')
    if (!el || !match) throw new DocumentError('STALE_REF')
    this.#doc.require(el)
    const p = new Paragraph(this.#doc, el)
    return match[2] ? p.range(Number(match[2]), Number(match[3])) : p
  }
  /** @internal */
  version() {
    return this.#binding.version()
  }
  /** @internal */
  inspect(ref?: string, offset = 0) {
    if (ref) {
      const obj = this.get(ref)
      return { type: obj instanceof TextRange ? 'TextRange' : 'Paragraph', ref, text: obj.text }
    }
    const nodes = paragraphNodes(this.#doc.body)
    const tables = all(this.#doc.body, 'tbl')
    const items = nodes.slice(offset, offset + 40).map((n, i) => {
      const p = new Paragraph(this.#doc, n)
      const td = ancestor(n, 'tc')
      const tr = td && ancestor(td, 'tr')
      const table = tr && ancestor(tr, 'tbl')
      const row = table && tr && children(table, 'tr').indexOf(tr) + 1
      const column = tr && td && children(tr, 'tc').indexOf(td) + 1
      return {
        type: 'Paragraph',
        ref: this.#binding.ref('p' + (offset + i + 1)),
        text: p.text.slice(0, 180),
        ...(table && row && column
          ? { cell: { tableIndex: tables.indexOf(table), row, column } }
          : {}),
        ...(p.images.length
          ? { images: p.images.map((i) => ({ name: i.name, alt: i.alt, available: i.available })) }
          : {}),
        headingLevel: p.headingLevel,
        section: p.sectionIndex
      }
    })
    return {
      type: 'Document',
      readOnly: this.readOnly,
      paragraphs: nodes.length,
      tables: tables.length,
      images: this.images.length,
      sections: this.sectionCount,
      controls: this.controls.length,
      attachments: this.attachments.length,
      comments: this.comments.length,
      revisions: this.revisions.length,
      items
    }
  }
  async render(options?: { page?: number }): Promise<{
    renderer: string
    pages: number
    images: { index: number; path: string; width: number; height: number }[]
  }> {
    return renderWordPreview(this.#doc.bytes(), options?.page)
  }
  check(ref?: string): {
    scope: string
    unchecked: string[]
    issues: readonly {
      level: string
      code: string
      partName?: string
      message: string
      origin: string
    }[]
  } {
    if (ref) this.get(ref)
    return { scope: 'structure', unchecked: ['layout'], issues: this.#doc.check() }
  }
  #serialize() {
    if (this.readOnly) throw new DocumentError('UNSUPPORTED_WRITE')
    const bytes = this.#doc.bytes()
    const issue = this.#doc.check(bytes).find((i) => {
      if (i.level !== 'error') return false
      const missingImage =
        i.code === 'image-missing' ||
        (i.code === 'rel-target-missing' && i.message.includes('/relationships/image '))
      return !(i.origin === 'existing' && missingImage)
    })
    if (issue) throw new DocumentError('INVALID_DOCUMENT', issue.message)
    return bytes
  }
  async save(): Promise<void> {
    await this.#binding.save(() => this.#serialize())
    this.#original = this.#snapshot()
  }
  async saveAs(path: string): Promise<void> {
    await this.#binding.save(() => this.#serialize(), path)
    this.#original = this.#snapshot()
  }
}
