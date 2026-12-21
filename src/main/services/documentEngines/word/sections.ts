import { posix } from 'node:path'
import { z } from 'zod'
import { DocumentError } from '../runtime/file'
import {
  add,
  appendTable,
  appendText,
  attr,
  children,
  first,
  main,
  prop,
  put,
  R,
  relPath,
  remove,
  wordType,
  WordPackage,
  W,
  xml
} from './package'
import { content, paragraphNodes, replace } from './text'
import type { PageOptions, PageSetup, BandType } from './index'
export function sections(doc: WordPackage) {
  const result: Element[] = []
  for (const block of children(doc.body)) {
    if (block.localName === 'p') {
      const s = first(first(block, 'pPr'), 'sectPr')
      if (s) result.push(s)
    }
  }
  result.push(first(doc.body, 'sectPr') ?? doc.body)
  return result
}
export function sectionIndex(doc: WordPackage, node: Element) {
  let top = node
  while (top.parentNode !== doc.body && top.parentNode?.nodeType === 1)
    top = top.parentNode as Element
  let i = 1
  for (const block of children(doc.body)) {
    if (block === top) return i
    if (first(first(block, 'pPr'), 'sectPr')) i++
  }
  throw new DocumentError('DELETED_OBJECT')
}
function section(doc: WordPackage, index: number, edit = false) {
  const s = sections(doc)[index - 1]
  if (!s) throw new DocumentError('INVALID_INDEX')
  if (!edit) return s
  doc.edit()
  return s === doc.body ? add(doc.body, 'sectPr') : s
}
const lengths = z.union([
  z.number(),
  z
    .string()
    .regex(/^\d+(?:\.\d+)?(?:cm|mm|in|pt)$/)
    .transform((input) => {
      const units = { pt: 1, cm: 72 / 2.54, mm: 72 / 25.4, in: 72 }
      const unit = input.slice(-2) as keyof typeof units
      return Number(input.slice(0, -2)) * units[unit]
    })
])
const size = lengths.pipe(z.number().positive().max(1584))
const margin = lengths.pipe(z.number().nonnegative().max(1584))
const page = z.strictObject({
  width: size.optional(),
  height: size.optional(),
  left: margin.optional(),
  top: margin.optional(),
  bottom: margin.optional(),
  right: margin.optional(),
  columns: z.number().int().min(1).max(45).optional(),
  columnGapPt: z.number().min(0).max(1584).optional(),
  pageNumberFormat: z
    .enum(['decimal', 'upperRoman', 'lowerRoman', 'upperLetter', 'lowerLetter'])
    .optional(),
  pageNumberStart: z.number().int().positive().nullable().optional(),
  differentFirstPage: z.boolean().optional()
})
export function setup(doc: WordPackage, index: number): Readonly<PageSetup> {
  const s = section(doc, index)
  const result: PageSetup = {}
  for (const [name, key] of [
    ['width', 'w'],
    ['height', 'h']
  ] as const) {
    const value = attr(first(s, 'pgSz'), key)
    if (value) result[name] = Number(value) / 20
  }
  for (const key of ['left', 'right', 'top', 'bottom'] as const) {
    const value = attr(first(s, 'pgMar'), key)
    if (value) result[key] = Number(value) / 20
  }
  const format = page.shape.pageNumberFormat.safeParse(attr(first(s, 'pgNumType'), 'fmt')).data
  if (format) result.pageNumberFormat = format
  const cols = first(s, 'cols')
  if (cols) {
    result.columns = Number(attr(cols, 'num')) || 1
    if (attr(cols, 'space')) result.columnGapPt = Number(attr(cols, 'space')) / 20
  }
  result.pageNumberStart = Number(attr(first(s, 'pgNumType'), 'start')) || null
  const title = first(s, 'titlePg')
  result.differentFirstPage = !!title && !['0', 'false', 'off'].includes(attr(title, 'val'))
  return Object.freeze(result)
}
export function setSetup(doc: WordPackage, index: number, options: PageOptions) {
  const { data: patch } = page.safeParse(options)
  if (!patch) throw new DocumentError('INVALID_PAGE')
  const s = section(doc, index, true)
  const size = { ...setup(doc, index), ...patch }
  if (patch.width !== undefined || patch.height !== undefined) {
    const el = prop(s, 'pgSz')
    const w = size.width ?? 612,
      h = size.height ?? 792
    put(el, 'w', Math.round(w * 20))
    put(el, 'h', Math.round(h * 20))
    put(el, 'orient', w > h ? 'landscape' : 'portrait')
  }
  for (const k of ['top', 'right', 'bottom', 'left'] as const)
    if (patch[k] !== undefined) put(prop(s, 'pgMar'), k, Math.round(patch[k] * 20))
  if (patch.pageNumberStart === null) first(s, 'pgNumType')?.removeAttributeNS(W, 'start')
  else if (patch.pageNumberStart !== undefined)
    put(prop(s, 'pgNumType'), 'start', patch.pageNumberStart)
  if (patch.pageNumberFormat) put(prop(s, 'pgNumType'), 'fmt', patch.pageNumberFormat)
  if (patch.columns !== undefined || patch.columnGapPt !== undefined) {
    const cols = prop(s, 'cols')
    children(cols, 'col').forEach(remove)
    put(cols, 'equalWidth', 1)
    if (patch.columns) put(cols, 'num', patch.columns)
    if (patch.columnGapPt !== undefined) put(cols, 'space', Math.round(20 * patch.columnGapPt))
  }
  if (patch.differentFirstPage) prop(s, 'titlePg')
  else if (patch.differentFirstPage === false) remove(first(s, 'titlePg'))
}
type Kind = 'header' | 'footer'
function reference(s: Element, kind: Kind, type: BandType) {
  return children(s, kind + 'Reference').find((v) => attr(v, 'type') === type)
}
function bind(s: Element, kind: Kind, type: BandType, id: string) {
  const before = children(s).find(
    (c) =>
      c.localName !== 'headerReference' && (kind === 'header' || c.localName !== 'footerReference')
  )
  const el = reference(s, kind, type) ?? add(s, kind + 'Reference', { type }, before ?? null)
  el.setAttributeNS(R, 'r:id', id)
}
function bandPart(doc: WordPackage, id: string) {
  const rel = children(doc.root(relPath(main))).find((c) => c.getAttribute('Id') === id)
  if (!rel || rel.getAttribute('TargetMode') === 'External')
    throw new DocumentError('MISSING_RELATIONSHIP', id)
  const file = posix.resolve('/word', rel.getAttribute('Target') ?? '').slice(1)
  if (!doc.has(file)) throw new DocumentError('MISSING_PART', file)
  return file
}
function newBand(doc: WordPackage, kind: Kind, source?: string) {
  let n = 1
  while (doc.has('word/' + kind + n + '.xml')) n++
  const file = 'word/' + kind + n + '.xml'
  const tag = kind === 'header' ? 'hdr' : 'ftr'
  const root = doc.root(
    file,
    source
      ? xml(doc.root(source))
      : '<w:' + tag + ' xmlns:w="' + W + '" xmlns:r="' + R + '"><w:p/></w:' + tag + '>'
  )
  if (source && doc.has(relPath(source))) {
    const rels = doc.root(relPath(file), xml(doc.root(relPath(source))))
    for (const rel of children(rels)) {
      if (rel.getAttribute('TargetMode') === 'External') continue
      const target = rel.getAttribute('Target') ?? ''
      if (!target.startsWith('/'))
        rel.setAttribute(
          'Target',
          posix.relative(posix.dirname(file), posix.join(posix.dirname(source), target))
        )
    }
  }
  return { root, id: doc.register(file, wordType(kind), R + '/' + kind) }
}
// Resolve inheritance on every access. Detach the next inherited section
// before assigning a private part to the edited section.
export function band(
  doc: WordPackage,
  index: number,
  kind: Kind,
  type: BandType,
  edit: boolean,
  copyFrom?: Element
) {
  if (!['default', 'first', 'even'].includes(type)) throw new DocumentError('INVALID_BAND')
  const part = copyFrom ? doc.partFor(copyFrom) : undefined
  if (copyFrom && copyFrom.localName !== (kind === 'header' ? 'hdr' : 'ftr'))
    throw new DocumentError('INVALID_BAND')
  const s = section(doc, index, edit)
  const list = sections(doc)
  const local = reference(s, kind, type)
  let inherited = local
  for (let i = index - 2; !inherited && i >= 0; i--) inherited = reference(list[i], kind, type)
  const id = inherited?.getAttributeNS(R, 'id')
  const source = id ? bandPart(doc, id) : undefined
  if (!edit) return source ? doc.root(source) : undefined
  if (index < list.length && !reference(list[index], kind, type)) {
    bind(section(doc, index + 1, true), kind, type, id || newBand(doc, kind).id)
  }
  if (part) {
    const clone = newBand(doc, kind, part)
    bind(s, kind, type, clone.id)
    return clone.root
  }
  if (
    local &&
    source &&
    !list.some(
      (other) =>
        other !== s &&
        children(other, kind + 'Reference').some(
          (el) => bandPart(doc, el.getAttributeNS(R, 'id') ?? '') === source
        )
    ) &&
    children(s, kind + 'Reference').filter(
      (e) => bandPart(doc, e.getAttributeNS(R, 'id') ?? '') === source
    ).length === 1
  ) {
    doc.edit(source)
    return doc.root(source)
  }
  const copy = newBand(doc, kind, source)
  bind(s, kind, type, copy.id)
  return copy.root
}
export function bandText(root?: Element) {
  return root
    ? paragraphNodes(root)
        .map((n) => content(n).text)
        .join('\n')
    : ''
}
export function replaceBand(root: Element, oldText: string, text: string) {
  if (!oldText) throw new DocumentError('INVALID_QUERY')
  const matches = paragraphNodes(root).flatMap((p) => {
    const value = content(p).text
    const i = value.indexOf(oldText)
    if (i < 0) return []
    if (value.lastIndexOf(oldText) !== i) throw new DocumentError('AMBIGUOUS_MATCH')
    return [{ p, i }]
  })
  if (matches.length !== 1) throw new DocumentError(matches.length ? 'AMBIGUOUS_MATCH' : 'NO_MATCH')
  const [{ p, i }] = matches
  replace(p, i, i + oldText.length, text)
}
export function writeBand(root: Element, value: string | readonly (readonly string[])[]) {
  const node = root.ownerDocument!.createElementNS(W, 'w:tmp')
  if (typeof value === 'string') appendText(add(node, 'p'), value)
  else appendTable(node, value)
  for (const c of children(root)) remove(c)
  while (node.firstChild) root.appendChild(node.firstChild)
}
export function pageNumber(root: Element, align: 'left' | 'center' | 'right') {
  if (!['left', 'center', 'right'].includes(align)) throw new DocumentError('INVALID_ALIGNMENT')
  const p = add(root, 'p')
  add(add(p, 'pPr'), 'jc', { val: align })
  appendText(add(p, 'fldSimple', { instr: ' PAGE ' }), '1')
}

export function split(doc: WordPackage, node: Element, type: string) {
  if (
    node.parentNode !== doc.body ||
    !['nextPage', 'continuous', 'evenPage', 'oddPage'].includes(type) ||
    first(first(node, 'pPr'), 'sectPr')
  )
    throw new DocumentError('INVALID_SECTION')
  const index = sectionIndex(doc, node)
  const next = section(doc, index, true)
  prop(node, 'pPr', true).appendChild(next.cloneNode(true))
  put(prop(next, 'type'), 'val', type)
  first(next, 'pgNumType')?.removeAttributeNS(W, 'start')
  return index + 1
}
