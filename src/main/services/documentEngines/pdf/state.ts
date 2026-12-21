import type { PDFDocument, PDFObject, PDFPage } from 'mupdf'
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { openPdfReader } from './reader'
import { DocumentError } from '../runtime/file'
import { findInstructions, replaceInstruction, type Hit } from './source'
import { snapshot, writable } from './native'

const normalized = (s: string) => s.normalize('NFKC').replace(/\s+/gu, '')
export class State {
  private readonly expected = new Map<number, string>()
  recheckText(id: number) {
    const text = this.load(id).toStructuredText('')
    try {
      this.expected.set(id, normalized(text.asText()))
    } finally {
      text.destroy()
    }
  }
  copyVerification(source: State, sourceId: number, id: number) {
    const expected = source.expected.get(sourceId)
    if (expected !== undefined) this.expected.set(id, expected)
  }
  replace(id: number, hit: Hit, replacement: string) {
    const page = this.load(id)
    const text = page.toStructuredText('')
    const original = normalized(text.asText())
    text.destroy()
    const needle = hit.context.slice(hit.offset, hit.offset + hit.codes.length)
    const context = normalized(hit.context)
    let start = original.indexOf(context)
    if (start < 0 || !normalized(needle)) throw new DocumentError('TEXT_NOT_REPLACEABLE')
    if (original.lastIndexOf(context) !== start) {
      // Repeated operands can only be disambiguated when their exact stream
      // order agrees with the full independently extracted page text.
      let decoded = ''
      start = -1
      for (const run of findInstructions(this.node(id))) {
        if (run.stream === hit.stream && run.start === hit.start) start = decoded.length
        decoded += normalized(run.context)
      }
      if (start < 0 || decoded !== original) throw new DocumentError('TEXT_NOT_REPLACEABLE')
    }
    const offset = start + normalized(hit.context.slice(0, hit.offset)).length
    const end = offset + normalized(needle).length
    const matches = page.search(needle, {})
    const expected = original.slice(0, offset) + normalized(replacement) + original.slice(end)
    return this.mutate(() => {
      const node = this.node(id)
      // replaceInstruction publishes fresh resource dictionaries and streams.
      // Retain the original indirect references until the geometry is checked.
      const contents = node.get('Contents'),
        resources = node.get('Resources')
      try {
        const result = replaceInstruction(this.doc, node, hit, replacement)
        if (matches.length === 1 && replacement.trim()) {
          const [x, y] = matches[0][0]
          const updated = this.load(id).search(replacement, {})
          if (
            !updated.some(
              ([quad]) => Math.hypot(quad[0] - x, quad[1] - y) < Math.max(2, hit.size * 0.6)
            )
          )
            throw new DocumentError('POSITION_CHANGED')
        }
        this.expected.set(id, expected)
        return result
      } catch (error) {
        node.put('Contents', contents)
        if (resources.isNull()) node.delete('Resources')
        else node.put('Resources', resources)
        throw error
      }
    })
  }
  appended(id: number, value: string) {
    if (this.expected.has(id)) this.expected.set(id, this.expected.get(id) + normalized(value))
  }
  private reader?: Promise<PDFDocumentProxy>
  private source?: Uint8Array
  private allowed?: boolean
  private closed = false
  version = 0
  readonly ids: number[]
  constructor(
    readonly doc: PDFDocument,
    bytes?: Uint8Array
  ) {
    this.source = bytes
    this.ids = Array.from({ length: doc.countPages() }, (_, i) => doc.findPage(i).asIndirect())
  }
  get editable() {
    return (this.allowed ??= writable(this.doc))
  }
  assertOpen() {
    if (this.closed) throw new DocumentError('CLOSED')
  }
  mutate<T>(fn: () => T) {
    this.assertOpen()
    if (!this.editable) throw new DocumentError('UNSUPPORTED_WRITE')
    const value = fn()
    this.version++
    this.source = undefined
    void this.discard()
    return value
  }
  at(index: number) {
    this.assertOpen()
    if (!Number.isSafeInteger(index) || index < 1 || index > this.ids.length)
      throw new DocumentError('INVALID_INDEX', {
        parameter: 'page',
        actual: Number.isFinite(index) ? index : String(index),
        min: 1,
        max: this.ids.length
      })
    return this.ids[index - 1]
  }
  index(id: number) {
    this.assertOpen()
    const index = this.ids.indexOf(id)
    if (index < 0) throw new DocumentError('STALE_REF')
    return index
  }
  node(id: number): PDFObject {
    return this.doc.findPage(this.index(id))
  }
  load(id: number): PDFPage {
    return this.doc.loadPage(this.index(id))
  }
  bytes() {
    this.assertOpen()
    if (!this.ids.length) throw new DocumentError('EMPTY_DOCUMENT')
    return (this.source ??= snapshot(this.doc))
  }
  view() {
    this.assertOpen()
    return (this.reader ??= openPdfReader(new Uint8Array(this.bytes())).promise)
  }
  async page(id: number) {
    return (await this.view()).getPage(this.index(id) + 1)
  }
  async verify() {
    if (!this.editable) throw new DocumentError('UNSUPPORTED_WRITE')
    const reader = await this.view()
    if (reader.numPages !== this.ids.length) throw new DocumentError('VERIFY_FAILED')
    for (let i = 1; i <= reader.numPages; i++) {
      const page = await reader.getPage(i)
      if (!page.view.every(Number.isFinite)) throw new DocumentError('INVALID_BOUNDS')
      const expected = this.expected.get(this.ids[i - 1])
      if (expected !== undefined) {
        const actual = (await page.getTextContent()).items
          .map((item) => ('str' in item ? item.str : ''))
          .join('')
        if (normalized(actual) !== expected) throw new DocumentError('TEXT_VERIFY_FAILED')
      }
    }
    return this.bytes()
  }
  private async discard() {
    const previous = this.reader
    this.reader = undefined
    if (previous) await (await previous).destroy()
  }
  async close() {
    if (this.closed) return
    this.closed = true
    this.doc.destroy()
    await this.discard()
  }
}
