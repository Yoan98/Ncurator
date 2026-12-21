import { createField, radio } from './forms'
import { writeFile } from 'node:fs/promises'
import type { Rect } from 'mupdf'
import { arrange, copyPage, extract } from './pages'
import {
  prepare,
  backend,
  append,
  number,
  color,
  bounds,
  drawText,
  rectangle,
  glyphs,
  resource,
  imageEntries,
  placeImage
} from './native'
import { State } from './state'
import { embedFieldText, findInstructions, type Hit } from './source'
export { prepare } from './native'
import { buildPdfPageText } from './textNormalizer'
import { buildOutline, buildMetadata, countPageImages } from './information'
import { renderPdfPage } from './render'
import {
  opened,
  DocumentError,
  FileBinding,
  openFile,
  previewPath,
  sdkObject
} from '../runtime/file'

export type PdfDocumentMetadata = {
  title?: string
  author?: string
  subject?: string
  keywords?: string
  creator?: string
  producer?: string
  creationDate?: string
  modificationDate?: string
}

export type PdfOutlineItem = {
  title: string
  pageNumber?: number
  depth: number
}

export type PageInfo = {
  width: number
  height: number
  rotation: number
  imageCount: number | null
  textLayer: 'available' | 'suspicious' | 'empty'
}

export type Bounds = { x: number; y: number; width: number; height: number }
export type DrawTextOptions = {
  x: number
  y: number
  fontSize: number
  color?: string
  font?: Uint8Array
  clip?: Bounds
}
export type PageSize = 'A4' | 'Letter' | { width: number; height: number }
export type ShapeOptions = { stroke?: string; fill?: string; lineWidth?: number; clip?: Bounds }
export type PathCommand =
  | ['move' | 'line', number, number]
  | ['curve', number, number, number, number, number, number]
  | ['close']
export type Replacement = { fontChanged: boolean; font: string }
export type FieldKind = 'text' | 'multiline' | 'checkbox' | 'dropdown'
export type MarkupKind = 'Highlight' | 'Underline' | 'StrikeOut' | 'Squiggly'
export type AnnotationInfo = { index: number; type: string; text: string; bounds: Bounds }
export type PdfField = {
  page: number
  name: string
  type: string
  value: string
  readOnly: boolean
  options?: string[]
}
export type PdfImage = { name: string; width: number; height: number }
export type PageLink = { bounds: Bounds; uri: string }

function box([x, y, right, bottom]: Rect): Bounds {
  return { x, y, width: right - x, height: bottom - y }
}
function pageSize(size: PageSize): Rect {
  const dimensions =
    size === 'A4'
      ? { width: 595.28, height: 841.89 }
      : size === 'Letter'
        ? { width: 612, height: 792 }
        : size
  return bounds({ ...dimensions, x: 0, y: 0 })
}

type MatchSet = { version: number; remaining: Set<Hit> }
export class TextMatch {
  readonly #state: State
  readonly #id: number
  readonly #hit: Hit
  readonly #matches: MatchSet
  constructor(state: State, id: number, hit: Hit, matches?: MatchSet) {
    this.#state = state
    this.#id = id
    this.#hit = hit
    this.#matches = matches ?? { version: state.version, remaining: new Set([hit]) }
    return sdkObject(this)
  }
  get pageIndex(): number {
    return this.#state.index(this.#id) + 1
  }
  async render(): Promise<{ path: string; width: number; height: number }> {
    return new Page(this.#state, this.#id).render()
  }
  get context(): string {
    return this.#hit.context
  }
  get offset(): number {
    return this.#hit.offset
  }
  get text(): string {
    return this.context.slice(this.offset, this.offset + this.#hit.codes.length)
  }
  replace(text: string): Replacement {
    const hit = this.#hit,
      matches = this.#matches
    if (matches.version !== this.#state.version || !matches.remaining.has(hit))
      throw new DocumentError('STALE_RANGE')
    const { delta, ...result } = this.#state.replace(this.#id, hit, text)
    // Only follow untouched operands of this find() result. Other queries,
    // and other matches within the rewritten operand, remain invalidated.
    for (const sibling of matches.remaining) {
      if (sibling.stream !== hit.stream) continue
      if (sibling.start === hit.start) matches.remaining.delete(sibling)
      else if (sibling.start >= hit.end) {
        sibling.start += delta
        sibling.end += delta
      }
    }
    matches.version = this.#state.version
    return result
  }
  delete(): void {
    this.replace('')
  }
}

export class TextMatches {
  readonly #items: readonly TextMatch[]
  constructor(items: TextMatch[]) {
    this.#items = items
    return sdkObject(this)
  }
  get length(): number {
    return this.#items.length
  }
  first(): TextMatch {
    if (!this.length) throw new DocumentError('TEXT_NOT_REPLACEABLE')
    return this.#items[0]
  }
  one(): TextMatch {
    if (this.length > 1)
      throw new DocumentError('AMBIGUOUS_MATCH', {
        count: this.length,
        relatedApi: 'TextMatches.all'
      })
    return this.first()
  }
  all(): readonly TextMatch[] {
    return this.#items.slice()
  }
}

const pageSource = Symbol('pageSource')
export class Page {
  readonly #state: State
  readonly #id: number
  constructor(state: State, id: number) {
    this.#state = state
    this.#id = id
    return sdkObject(this)
  }
  /** @internal */
  get [pageSource]() {
    return this.#state
  }
  get index(): number {
    return this.#state.index(this.#id) + 1
  }
  get bounds(): Bounds {
    return box(this.#state.load(this.#id).getBounds())
  }
  get fields(): readonly PdfField[] {
    const page = this.index
    return this.#state
      .load(this.#id)
      .getWidgets()
      .map((w) => ({
        page,
        name: w.getName(),
        type: w.getFieldType(),
        value: w.getValue(),
        readOnly: w.isReadOnly(),
        ...(w.isChoice() ? { options: w.getOptions(true) } : {})
      }))
  }
  async text(): Promise<string> {
    const page = await this.#state.page(this.#id)
    return buildPdfPageText((await page.getTextContent()).items).text
  }
  async info(): Promise<PageInfo> {
    const page = await this.#state.page(this.#id)
    const { width, height, rotation } = page.getViewport({ scale: 1 })
    const content = buildPdfPageText((await page.getTextContent()).items)
    return {
      width,
      height,
      rotation,
      imageCount: await countPageImages(page),
      textLayer: !content.text ? 'empty' : content.suspicious ? 'suspicious' : 'available'
    }
  }
  async render(area?: Bounds): Promise<{ path: string; width: number; height: number }> {
    const page = await this.#state.page(this.#id)
    if (area) bounds(area)
    const { bytes, width, height } = await renderPdfPage(page, area)
    const path = await previewPath()
    await writeFile(path, bytes, { flag: 'wx' })
    return { path, width, height }
  }
  search(text: string): readonly (readonly Bounds[])[] {
    if (!text) throw new DocumentError('INVALID_QUERY')
    return this.#state
      .load(this.#id)
      .search(text, {})
      .map((line) =>
        line.map((q) => {
          const xs = [q[0], q[2], q[4], q[6]],
            ys = [q[1], q[3], q[5], q[7]]
          return box([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
        })
      )
  }
  find(query: string): TextMatches {
    const hits = findInstructions(this.#state.node(this.#id), query)
    const matches = { version: this.#state.version, remaining: new Set(hits) }
    return new TextMatches(hits.map((hit) => new TextMatch(this.#state, this.#id, hit, matches)))
  }
  measureText(text: string, options: { fontSize: number; font?: Uint8Array }): number {
    number(options.fontSize, true)
    return glyphs(text, options.font).width * options.fontSize
  }
  drawText(text: string, options: DrawTextOptions): void {
    if (options.clip) bounds(options.clip)
    this.#state.mutate(() => drawText(this.#state.doc, this.#state.load(this.#id), text, options))
    this.#state.appended(this.#id, text)
  }
  drawRect(rect: Bounds, options: ShapeOptions = {}): void {
    this.#paint(rectangle(rect), options)
  }
  drawPath(commands: readonly PathCommand[], options: ShapeOptions = {}): void {
    if (!commands.length || commands[0][0] !== 'move') throw new DocumentError('INVALID_PATH')
    const path = commands
      .map(([op, ...args]) => {
        const code = { move: 'm', line: 'l', curve: 'c', close: 'h' }[op]
        if (!code || args.length !== (op === 'curve' ? 6 : op === 'close' ? 0 : 2))
          throw new DocumentError('INVALID_PATH')
        return [...args.map((v) => number(v)), code].join(' ')
      })
      .join('\n')
    this.#paint(path, options)
  }
  #paint(path: string, options: ShapeOptions) {
    const stroke = options.stroke || (!options.fill && '#000000')
    const draw = [
      stroke && color(stroke) + ' RG',
      options.fill && color(options.fill) + ' rg',
      number(options.lineWidth ?? 1, true) + ' w',
      path,
      options.fill ? (stroke ? 'B' : 'f') : 'S'
    ]
      .filter(Boolean)
      .join('\n')
    this.#state.mutate(() =>
      append(this.#state.doc, this.#state.load(this.#id), draw, options.clip)
    )
  }
  addImage(bytes: Uint8Array, area: Bounds, clip?: Bounds): void {
    if (clip) bounds(clip)
    this.#state.mutate(() =>
      placeImage(this.#state.doc, this.#state.load(this.#id), bytes, area, clip)
    )
  }
  get images(): readonly PdfImage[] {
    return imageEntries(this.#state.node(this.#id)).map(({ name, image }) => ({
      name,
      width: image.get('Width').asNumber(),
      height: image.get('Height').asNumber()
    }))
  }
  #image(name: string) {
    const entry = imageEntries(this.#state.node(this.#id)).find((it) => it.name === name)
    if (!entry) throw new DocumentError('IMAGE_NOT_FOUND')
    return entry.image
  }
  extractImage(name: string): Uint8Array {
    const image = this.#state.doc.loadImage(this.#image(name))
    const pixmap = image.toPixmap()
    try {
      return new Uint8Array(pixmap.asPNG())
    } finally {
      pixmap.destroy()
      image.destroy()
    }
  }
  replaceImage(name: string, bytes: Uint8Array): void {
    this.#image(name)
    const { doc } = this.#state
    this.#state.mutate(() =>
      resource(
        doc,
        this.#state.node(this.#id),
        'XObject',
        doc.addImage(new (backend().Image)(bytes)),
        name
      )
    )
  }
  setRotation(degrees: 0 | 90 | 180 | 270): void {
    if (![0, 90, 180, 270].includes(degrees)) throw new DocumentError('INVALID_ROTATION')
    this.#state.mutate(() => this.#state.node(this.#id).put('Rotate', degrees))
  }
  setCrop(area: Bounds): void {
    this.#state.mutate(() => this.#state.load(this.#id).setPageBox('CropBox', bounds(area)))
  }
  get links(): readonly PageLink[] {
    return this.#state
      .load(this.#id)
      .getLinks()
      .map((link) => ({ bounds: box(link.getBounds()), uri: link.getURI() }))
  }
  addLink(area: Bounds, uri: string): void {
    this.#state.mutate(() => this.#state.load(this.#id).createLink(bounds(area), uri))
  }
  addField(name: string, kind: FieldKind, area: Bounds, choices?: readonly string[]): void {
    this.#ensureName(name)
    this.#state.mutate(() =>
      createField(this.#state.doc, this.#state.load(this.#id), name, kind, area, choices)
    )
  }
  addRadioGroup(name: string, options: readonly { value: string; bounds: Bounds }[]): void {
    this.#ensureName(name)
    this.#state.mutate(() => radio(this.#state.doc, this.#state.load(this.#id), name, options))
  }
  #ensureName(name: string) {
    if (
      this.#state.ids.some((id) =>
        this.#state
          .load(id)
          .getWidgets()
          .some((w) => w.getName() === name)
      )
    )
      throw new DocumentError('DUPLICATE_FIELD')
  }
  get annotations(): readonly AnnotationInfo[] {
    return this.#state
      .load(this.#id)
      .getAnnotations()
      .map((item, i) => ({
        index: i + 1,
        type: item.getType(),
        bounds: box(item.getBounds()),
        text: item.getContents()
      }))
  }
  addMarkup(kind: MarkupKind, area: Bounds, text = ''): void {
    if (!['Highlight', 'Underline', 'StrikeOut', 'Squiggly'].includes(kind))
      throw new DocumentError('INVALID_MARKUP')
    const [x, y, r, b] = bounds(area)
    this.#state.mutate(() => {
      const mark = this.#state.load(this.#id).createAnnotation(kind)
      mark.setQuadPoints([[x, y, r, y, x, b, r, b]])
      mark.setContents(text)
      mark.update()
    })
  }
  deleteAnnotation(index: number): void {
    const page = this.#state.load(this.#id),
      items = page.getAnnotations()
    if (!Number.isInteger(index) || !items[index - 1])
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'index',
        actual: index,
        min: 1,
        max: items.length
      })
    this.#state.mutate(() => page.deleteAnnotation(items[index - 1]))
  }
  redact(area: Bounds): void {
    const rect = bounds(area)
    this.#state.mutate(() => {
      const page = this.#state.load(this.#id)
      const annotation = page.createAnnotation('Redact')
      annotation.setRect(rect)
      annotation.applyRedaction(
        1,
        backend().PDFPage.REDACT_IMAGE_PIXELS,
        backend().PDFPage.REDACT_LINE_ART_REMOVE_IF_COVERED,
        backend().PDFPage.REDACT_TEXT_REMOVE
      )
      this.#state.recheckText(this.#id)
    })
  }
  addNote(area: Bounds, text: string): void {
    const rect = bounds(area)
    this.#state.mutate(() => {
      const note = this.#state.load(this.#id).createAnnotation('Text')
      note.setRect(rect)
      note.setContents(text)
      note.update()
    })
  }
}

/**
 * @api 页码从 1 开始。
 * @apiFor get add copy remove reorder
 */
export class Pages {
  readonly #state: State
  constructor(state: State) {
    this.#state = state
    return sdkObject(this)
  }
  get length(): number {
    return this.#state.ids.length
  }
  get(index: number): Page {
    return new Page(this.#state, this.#state.at(index))
  }
  *[Symbol.iterator](): IterableIterator<Page> {
    for (const id of this.#state.ids.slice()) yield new Page(this.#state, id)
  }
  add(options: { size: PageSize; at?: number }): Page {
    const { doc, ids } = this.#state
    const index = options.at ?? ids.length + 1
    if (index !== ids.length + 1) this.#state.at(index)
    const page = this.#state.mutate(() => {
      const node = doc.addPage(pageSize(options.size), 0, {}, '')
      doc.insertPage(index - 1, node)
      ids.splice(index - 1, 0, node.asIndirect())
      return node
    })
    return new Page(this.#state, page.asIndirect())
  }
  copy(index: number | Page, options?: { at?: number; fieldNamePrefix?: string }): Page {
    const state = this.#state
    const source = index instanceof Page ? index[pageSource] : state
    const from = index instanceof Page ? index.index : index
    const original = source.at(from)
    if (!source.editable) throw new DocumentError('UNSUPPORTED_WRITE')
    const at = options?.at ?? state.ids.length + 1
    if (at !== state.ids.length + 1) state.at(at)
    const id = state.mutate(() =>
      copyPage(state.doc, source.doc, from - 1, at - 1, options?.fieldNamePrefix)
    )
    state.ids.splice(at - 1, 0, id)
    state.copyVerification(source, original, id)
    return new Page(state, id)
  }
  remove(index: number): void {
    this.#state.at(index)
    const order = this.#state.ids.map((_, i) => i).filter((i) => i !== index - 1)
    this.#state.mutate(() => arrange(this.#state.doc, order))
    this.#state.ids.splice(index - 1, 1)
  }
  reorder(order: readonly number[]): void {
    const ids = order.map((index) => this.#state.at(index))
    if (order.length !== this.#state.ids.length || new Set(ids).size !== order.length)
      throw new DocumentError('INVALID_ORDER')
    this.#state.mutate(() => {
      arrange(
        this.#state.doc,
        order.map((i) => i - 1)
      )
      this.#state.ids.splice(0, ids.length, ...ids)
    })
  }
}

export class PDF {
  readonly #state: State
  readonly #binding: FileBinding
  private constructor(state: State, binding: FileBinding) {
    this.#state = state
    this.#binding = binding
    return sdkObject(this)
  }
  static create(): PDF {
    return new PDF(new State(new (backend().PDFDocument)()), new FileBinding('.pdf'))
  }
  static open(path: string): Promise<PDF> {
    return opened(PDF.prototype, PDF.#load(path))
  }
  static async #load(path: string): Promise<PDF> {
    await prepare()
    const { data, binding } = await openFile(
      path,
      '.pdf',
      (bytes) => new State(new (backend().PDFDocument)(bytes), bytes)
    )
    return new PDF(data, binding)
  }
  extractPages(order: readonly number[]): PDF {
    const bytes = extract(this.#state, order)
    return new PDF(new State(new (backend().PDFDocument)(bytes), bytes), new FileBinding('.pdf'))
  }
  addBookmark(title: string, page: number): void {
    this.#state.at(page)
    if (!title.trim()) throw new DocumentError('INVALID_TITLE')
    this.#state.mutate(() => {
      const iterator = this.#state.doc.outlineIterator()
      try {
        while (iterator.item() && iterator.next() === 0) continue
        iterator.insert({ title, uri: '#page=' + page, open: false })
      } finally {
        iterator.destroy()
      }
    })
  }
  get pages(): Pages {
    return new Pages(this.#state)
  }
  get editable(): boolean {
    return this.#state.editable
  }
  async outline(): Promise<readonly PdfOutlineItem[]> {
    return buildOutline(await this.#state.view())
  }
  async metadata(): Promise<PdfDocumentMetadata> {
    return buildMetadata((await (await this.#state.view()).getMetadata()).info)
  }
  setMetadata(
    values: Partial<Pick<PdfDocumentMetadata, 'title' | 'author' | 'subject' | 'keywords'>>
  ): void {
    this.#state.mutate(() => {
      for (const key of ['title', 'author', 'subject', 'keywords'] as const) {
        if (values[key] !== undefined)
          this.#state.doc.setMetaData('info:' + key[0].toUpperCase() + key.slice(1), values[key])
      }
    })
  }
  get fields(): readonly PdfField[] {
    return this.#state.ids.flatMap((id) => new Page(this.#state, id).fields)
  }
  get attachments(): readonly string[] {
    this.#state.assertOpen()
    return Object.keys(this.#state.doc.getEmbeddedFiles())
  }
  attachmentBytes(name: string): Uint8Array {
    const files = this.#state.doc.getEmbeddedFiles()
    const data = Object.hasOwn(files, name) && this.#state.doc.getEmbeddedFileContents(files[name])
    if (!data) throw new DocumentError('MISSING_ATTACHMENT')
    try {
      return new Uint8Array(data.asUint8Array())
    } finally {
      data.destroy()
    }
  }
  addAttachment(name: string, data: Uint8Array, mimeType = 'application/octet-stream'): void {
    if (
      !name ||
      name.includes('/') ||
      name.includes('\\') ||
      !(data instanceof Uint8Array) ||
      this.attachments.includes(name)
    )
      throw new DocumentError('INVALID_ATTACHMENT')
    this.#state.mutate(() => {
      const doc = this.#state.doc,
        now = new Date()
      doc.insertEmbeddedFile(name, doc.addEmbeddedFile(name, mimeType, data, now, now))
    })
  }
  deleteAttachment(name: string): void {
    if (!this.attachments.includes(name)) throw new DocumentError('MISSING_ATTACHMENT')
    this.#state.mutate(() => this.#state.doc.deleteEmbeddedFile(name))
  }
  setField(name: string, value: string | boolean): void {
    const matches = this.#state.ids.flatMap((id) => {
      const page = this.#state.load(id)
      return page
        .getWidgets()
        .filter((w) => w.getName() === name)
        .map((w) => ({ w, page }))
    })
    const first = matches[0]?.w
    if (!first) throw new DocumentError('FIELD_NOT_FOUND')
    if (matches.some(({ w }) => w.isReadOnly())) throw new DocumentError('READ_ONLY_FIELD')
    this.#state.mutate(() => {
      let ok = false
      if (typeof value === 'string' && first.isRadioButton() && value !== 'Off') {
        const selected = matches.find(({ w }) => !w.getObject().get('AP', 'N', value).isNull())
        if (selected)
          ok = selected.w.getObject().get('AS').asName() === value || Boolean(selected.w.toggle())
      }
      if (typeof value === 'boolean' && first.isCheckbox())
        ok = value !== (first.getValue() !== 'Off') ? Boolean(first.toggle()) : true
      if (
        typeof value === 'string' &&
        first.isText() &&
        (!first.getMaxLen() || value.length <= first.getMaxLen())
      )
        ok = Boolean(first.setTextValue(value))
      if (typeof value === 'string' && first.isChoice() && first.getOptions(true).includes(value))
        ok = Boolean(first.setChoiceValue(value))
      if (!ok) throw new DocumentError('INVALID_FIELD_VALUE')
      for (const { w, page } of matches) {
        w.update()
        page.update()
        if (w.isText() || w.isChoice()) embedFieldText(this.#state.doc, w.getObject())
      }
    })
  }
  /** @internal */
  pageRef(index: number) {
    this.#state.at(index)
    return this.#binding.ref('p' + index)
  }
  #savedVersion = 0
  async #publish(path?: string) {
    const version = this.#state.version
    await this.#binding.save(() => this.#state.verify(), path)
    this.#savedVersion = version
  }
  async save(): Promise<void> {
    await this.#publish()
  }
  async saveAs(path: string): Promise<void> {
    await this.#publish(path)
  }
  async check(ref?: string): Promise<{
    scope: string
    pages: number
    issues: { page: number; code: string }[]
    unchecked: string[]
  }> {
    const target = ref ? this.get(ref) : undefined
    const index = target instanceof TextMatch ? target.pageIndex : target?.index
    const issues: { page: number; code: string }[] = []
    const first = index ?? 1,
      last = index ?? this.pages.length
    for (let i = first; i <= last; i++) {
      const info = await this.pages.get(i).info()
      if (!(info.width > 0 && info.height > 0)) issues.push({ page: i, code: 'INVALID_BOUNDS' })
      if (info.textLayer !== 'available')
        issues.push({ page: i, code: 'TEXT_LAYER_' + info.textLayer.toUpperCase() })
    }
    return {
      scope: 'pageGeometry,textLayer',
      pages: last - first + 1,
      issues,
      unchecked: ['layout', 'readingOrder', 'fontCoverage']
    }
  }
  get(ref: string): Page | TextMatch {
    const key = this.#binding.resolve(ref)
    const match = /^p([1-9]\d*)(?:@(\d+)-(\d+)-(\d+)-(\d+))?$/.exec(key)
    if (!match || this.#state.version !== this.#savedVersion) throw new DocumentError('STALE_REF')
    const [index, stream, start, offset, length] = match.slice(1).map(Number)
    if (!match[2]) return this.pages.get(index)
    const id = this.#state.at(index)
    const node = this.#state.node(id)
    const run = findInstructions(node).find((h) => h.stream === stream && h.start === start)
    if (!run || !length || offset + length > run.codes.length) throw new DocumentError('STALE_REF')
    const hit = findInstructions(node, run.context.slice(offset, offset + length)).find(
      (h) => h.stream === stream && h.start === start && h.offset === offset
    )
    if (!hit) throw new DocumentError('STALE_REF')
    return new TextMatch(this.#state, id, hit)
  }

  /** @internal */
  version() {
    return this.#binding.version()
  }

  /** @internal */
  async inspect(ref?: string, offset = 0) {
    if (ref) {
      const page = this.get(ref)
      if (page instanceof TextMatch)
        return { type: 'TextMatch', ref, text: page.text, context: page.context }
      const fields = page.fields
      return {
        type: 'Page',
        ref,
        page: page.index,
        ...(await page.info()),
        text: (await page.text()).slice(0, 180),
        ...(fields.length
          ? {
              fieldCount: fields.length,
              fields: fields
                .slice(0, 40)
                .map(({ name, type, readOnly }) => ({ name, type, readOnly }))
            }
          : {})
      }
    }
    return {
      type: 'PDF',
      pages: this.pages.length,
      items: Array.from({ length: Math.min(40, this.pages.length - offset) }, (_, i) => ({
        type: 'Page',
        page: i + offset + 1,
        ref: this.#binding.ref('p' + (i + offset + 1))
      }))
    }
  }

  close(): Promise<void> {
    return this.#state.close()
  }
}
