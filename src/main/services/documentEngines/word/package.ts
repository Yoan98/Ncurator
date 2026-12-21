import { DOMParser, XMLSerializer } from '@xmldom/xmldom'
import { unzipSync, zipSync, strFromU8, strToU8, type Unzipped } from 'fflate'
import { createDocx, toUint8Array, openDocx, validate } from '@office-kit/docx'
import { posix } from 'node:path'
import { DocumentError } from '../runtime/file'

export const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
export const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
export const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml'
export const W15 = 'http://schemas.microsoft.com/office/word/2012/wordml'
const REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CT = 'http://schemas.openxmlformats.org/package/2006/content-types'
export const main = 'word/document.xml'
export const xml = (node: Node) => new XMLSerializer().serializeToString(node)
export function parse(value: string) {
  return new DOMParser({
    errorHandler: {
      warning: () => {},
      error: () => {
        throw new DocumentError('INVALID_XML')
      },
      fatalError: () => {
        throw new DocumentError('INVALID_XML')
      }
    }
  }).parseFromString(value, 'application/xml')
}
export function children(node: Element, name?: string) {
  return Array.from(node.childNodes).filter(
    (v): v is Element =>
      v.nodeType === 1 &&
      (!name || ((v as Element).namespaceURI === W && (v as Element).localName === name))
  )
}
export const first = (el: Element | undefined, name: string) =>
  el ? children(el, name)[0] : undefined
export const all = (el: Element, name: string) => Array.from(el.getElementsByTagNameNS(W, name))
export const attr = (el: Element | undefined, key: string) => el?.getAttributeNS(W, key) ?? ''
export const put = (el: Element, key: string, value: string | number) =>
  el.setAttributeNS(W, 'w:' + key, String(value))
export function add(
  parent: Element,
  name: string,
  attrs: Record<string, string | number> = {},
  before: Node | null = null
) {
  const el = parent.ownerDocument!.createElementNS(W, 'w:' + name)
  for (const [k, v] of Object.entries(attrs)) put(el, k, v)
  parent.insertBefore(el, before)
  return el
}
export const prop = (parent: Element, name: string, front = false) =>
  first(parent, name) ?? add(parent, name, {}, front ? parent.firstChild : null)
export function remove(node: Node | undefined) {
  if (node) node.parentNode?.removeChild(node)
}
export const parentOf = (el: Node) => el.parentNode as Element | null
export function ancestor(node: Node, name: string) {
  for (let el = parentOf(node); el && el.nodeType === 1; el = parentOf(el))
    if (el.namespaceURI === W && el.localName === name) return el
  return null
}
export function setText(t: Element, text: string) {
  if (
    typeof text !== 'string' ||
    Array.from(text).some((c) => c.charCodeAt(0) < 32 && !'\r\n\t'.includes(c))
  )
    throw new DocumentError('INVALID_TEXT')
  t.textContent = text
  if (/^\s|\s$/u.test(text))
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
}
export function appendText(parent: Element, text: string) {
  if (typeof text !== 'string') throw new DocumentError('INVALID_TEXT')
  const r = add(parent, 'r')
  for (const v of text.split(/(\r\n?|\n|\t)/u)) {
    if (v === '\t') add(r, 'tab')
    else if (/^[\r\n]/.test(v)) add(r, 'br')
    else if (v) setText(add(r, 't'), v)
  }
  return r
}
export function appendTable(
  parent: Element,
  rows: readonly (readonly string[])[],
  before: Node | null = null
) {
  if (
    !Array.isArray(rows) ||
    !rows[0]?.length ||
    rows.some(
      (row) =>
        !Array.isArray(row) ||
        row.length !== rows[0].length ||
        row.some((v) => typeof v !== 'string')
    )
  )
    throw new DocumentError('INVALID_TABLE')
  const tbl = add(parent, 'tbl', {}, before)
  const pr = add(tbl, 'tblPr')
  add(pr, 'tblW', { type: 'pct', w: 5000 })
  const lines = add(pr, 'tblBorders')
  for (const name of ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'])
    add(lines, name, { val: 'single', sz: 4, color: 'B8C5D2' })
  const grid = add(tbl, 'tblGrid')
  const w = Math.max(1, Math.floor(9000 / rows[0].length))
  for (let i = 0; i < rows[0].length; i++) add(grid, 'gridCol', { w })
  for (const values of rows) {
    const tr = add(tbl, 'tr')
    for (const value of values) {
      const tc = add(tr, 'tc')
      add(add(tc, 'tcPr'), 'tcW', { type: 'dxa', w })
      appendText(add(tc, 'p'), value)
    }
  }
  return tbl
}

export const relPath = (file: string) =>
  posix.join(posix.dirname(file), '_rels', posix.basename(file) + '.rels')
export const wordType = (type: string) =>
  'application/vnd.openxmlformats-officedocument.wordprocessingml.' + type + '+xml'

// Keep unedited package parts byte-for-byte. Raw markup includes vendor
// extensions, reply threads, text fields and drawings absent from a text tree.
export class WordPackage {
  readonly entries: Unzipped
  readonly body: Element
  readonly #docs = new Map<string, Document>()
  readonly #changed = new Set<string>()
  readonly #source: Uint8Array
  #initial?: ReturnType<typeof validate>
  constructor(
    bytes = toUint8Array(createDocx({ paragraphs: [] })),
    readonly readOnly = false
  ) {
    this.#source = bytes
    this.entries = unzipSync(bytes)
    const body = first(this.root(main), 'body')
    if (!body) throw new DocumentError('INVALID_DOCUMENT')
    this.body = body
  }
  root(part: string, initial?: string) {
    let doc = this.#docs.get(part)
    if (!doc) {
      const data = this.entries[part]
      if (!data && !initial) throw new DocumentError('MISSING_PART', part)
      doc = parse(data ? strFromU8(data) : initial!)
      if (!data) this.#changed.add(part)
      this.#docs.set(part, doc)
    }
    return doc.documentElement
  }
  has(part: string) {
    return !!this.entries[part] || this.#docs.has(part)
  }
  edit(part = main) {
    if (this.readOnly) throw new DocumentError('UNSUPPORTED_WRITE')
    this.#changed.add(part)
  }
  partFor(el: Element) {
    this.require(el)
    for (const [part, doc] of this.#docs) if (el.ownerDocument === doc) return part
    throw new DocumentError('FOREIGN_OBJECT')
  }
  editNode(el: Element) {
    this.edit(this.partFor(el))
  }
  require(el: Element) {
    let node: Node | null = el
    while (node?.parentNode) node = node.parentNode
    if (node !== el.ownerDocument) throw new DocumentError('DELETED_OBJECT')
  }
  // A header, footer or another shape can still use the same image part.
  removeUnusedMedia(part: string) {
    if (!part.startsWith('word/media/') || !this.entries[part]) return
    try {
      for (const path of Object.keys(this.entries)) {
        if (!path.endsWith('.rels')) continue
        const base = posix.dirname(posix.dirname('/' + path))
        for (const rel of children(this.root(path))) {
          if (rel.getAttribute('TargetMode') === 'External') continue
          const target = rel.getAttribute('Target')
          if (!target) continue
          if (posix.resolve(base, decodeURIComponent(target)).slice(1) === part) return
        }
      }
    } catch {
      // If another part is unreadable, keep the asset rather than risk a dangling reference.
      return
    }
    this.edit('[Content_Types].xml')
    remove(
      children(this.root('[Content_Types].xml')).find(
        (e) => e.getAttribute('PartName') === '/' + part
      )
    )
    delete this.entries[part]
  }
  register(part: string, contentType: string, relation: string) {
    const id = this.link(posix.relative('word', part), relation)
    this.edit('[Content_Types].xml')

    const types = this.root('[Content_Types].xml')
    if (!children(types).some((n) => n.getAttribute('PartName') === '/' + part)) {
      const t = types.ownerDocument!.createElementNS(CT, 'Override')
      t.setAttribute('PartName', '/' + part)
      t.setAttribute('ContentType', contentType)
      types.appendChild(t)
    }
    return id
  }
  link(target: string, relation?: string) {
    const path = relPath(main)
    this.edit(path)
    const rels = this.root(path, '<Relationships xmlns="' + REL + '"/>')
    const link = rels.ownerDocument!.createElementNS(REL, 'Relationship')
    const ids = new Set(children(rels).map((v) => v.getAttribute('Id')))
    let i = 1
    while (ids.has('rId' + i)) i++
    const id = 'rId' + i
    link.setAttribute('Id', id)
    link.setAttribute('Type', relation ?? R + '/hyperlink')
    link.setAttribute('Target', target)
    if (!relation) link.setAttribute('TargetMode', 'External')
    rels.appendChild(link)
    return id
  }
  openingVersion() {
    return new WordPackage(this.#source, true)
  }
  parts() {
    for (const part of this.#changed) {
      const doc = this.#docs.get(part)
      if (doc) this.entries[part] = strToU8(xml(doc))
    }
    return this.entries
  }
  bytes() {
    return zipSync(this.parts(), { level: 4 })
  }
  check(bytes = this.bytes()) {
    const issues = validate(openDocx(bytes))
    if (!issues.length) return []
    this.#initial ??= validate(openDocx(this.#source))
    // Match by relationship, part and missing target, accounting for repeats.
    // A new dangling reference to another image must still block publication.
    const key = (item: (typeof issues)[number]) =>
      JSON.stringify([item.level, item.code, item.partName, item.message])
    const existing = new Map<string, number>()
    for (const issue of this.#initial) existing.set(key(issue), (existing.get(key(issue)) ?? 0) + 1)
    return issues.map((issue) => {
      const id = key(issue),
        count = existing.get(id) ?? 0
      if (count) existing.set(id, count - 1)
      const { level, code, partName, message } = issue
      return { level, code, partName, message, origin: count ? 'existing' : 'new' }
    })
  }
}
