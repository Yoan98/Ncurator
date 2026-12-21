import { rgb, invalidOptions } from '../runtime/options'
import { z } from 'zod'
import { DocumentError } from '../runtime/file'
import {
  W,
  all,
  ancestor,
  appendText,
  attr,
  children,
  first,
  parentOf,
  prop,
  put,
  remove,
  setText,
  type WordPackage
} from './package'
import type { TextStyle } from './index'

type Piece = { node: Element; text: string; start: number; end: number }
const visible: Record<string, string> = {
  tab: '\t',
  br: '\n',
  cr: '\n',
  noBreakHyphen: '‑',
  softHyphen: '­'
}
export function content(p: Element) {
  const pieces: Piece[] = []
  let text = ''
  function walk(node: Element) {
    for (const el of children(node)) {
      const name = el.localName
      if (
        el.namespaceURI !== W ||
        ['del', 'moveFrom', 'pPr', 'rPr', 'drawing', 'pict', 'instrText', 'delText', 'p'].includes(
          name
        )
      )
        continue
      if (name === 't' || Object.hasOwn(visible, name)) {
        const value = name === 't' ? (el.textContent ?? '') : visible[name]
        const start = text.length
        text += value
        pieces.push({ node: el, text: value, start, end: text.length })
      } else walk(el)
    }
  }
  walk(p)
  return { text, pieces }
}
export function paragraphNodes(el: Element): Element[] {
  if (el.localName === 'p') return [el]
  return all(el, 'p').filter(
    (n) => !ancestor(n, 'txbxContent') && !ancestor(n, 'del') && !ancestor(n, 'moveFrom')
  )
}

// Continue an ordinary trailing run in place. Never extend a hyperlink, field,
// revision, hidden span or embedded object by copying its markup to new text.
export function appendParagraphText(paragraph: Element, text: string) {
  const run = children(paragraph).at(-1)
  if (run?.namespaceURI === W && run.localName === 'r' && typeof text === 'string') {
    const parts = children(run)
    const last = parts.at(-1)
    const style = first(run, 'rPr')
    if (
      last?.localName === 't' &&
      last.textContent &&
      parts.every((n) => n.namespaceURI === W && (n.localName === 't' || n.localName === 'rPr')) &&
      !['vanish', 'webHidden', 'specVanish', 'rPrChange', 'rStyle'].some((key) =>
        first(style, key)
      ) &&
      !all(paragraph, 'fldChar').length
    ) {
      if (!/[\r\n\t]/u.test(text)) return setText(last, last.textContent + text)
      const next = appendText(paragraph, text)
      if (style) next.insertBefore(style.cloneNode(true), next.firstChild)
      return
    }
  }
  appendText(paragraph, text)
}

function selected(p: Element, start: number, end: number) {
  const { pieces, text } = content(p)
  if (
    start < 0 ||
    end > text.length ||
    end <= start ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end)
  )
    throw new DocumentError('INVALID_RANGE')
  if (
    [start, end].some(
      (i) =>
        i > 0 &&
        i < text.length &&
        /[\uD800-\uDBFF]/u.test(text[i - 1]) &&
        /[\uDC00-\uDFFF]/u.test(text[i])
    )
  )
    throw new DocumentError('INVALID_RANGE')
  return pieces.filter((v) => v.end > start && v.start < end)
}
export function editable(p: Element, start: number, end: number) {
  const items = selected(p, start, end)
  const fields = new Set<Element>()
  let depth = 0
  for (const child of all(p, '*')) {
    if (child.localName === 'fldChar')
      depth +=
        attr(child, 'fldCharType') === 'begin' ? 1 : attr(child, 'fldCharType') === 'end' ? -1 : 0
    if (depth > 0 && child.localName === 't') fields.add(child)
  }
  const link = ancestor(items[0].node, 'hyperlink')
  const inserted = ancestor(items[0].node, 'ins')
  for (const item of items)
    if (
      item.node.localName !== 't' ||
      parentOf(item.node)?.localName !== 'r' ||
      fields.has(item.node) ||
      ancestor(item.node, 'fldSimple') ||
      ancestor(item.node, 'hyperlink') !== link ||
      ancestor(item.node, 'ins') !== inserted ||
      ancestor(item.node, 'moveTo')
    )
      throw new DocumentError('UNSUPPORTED_TEXT_RANGE')
  return items
}

export function replace(p: Element, start: number, end: number, value: string) {
  if (typeof value !== 'string' || /[\r\n\t]/u.test(value)) throw new DocumentError('INVALID_TEXT')
  const pieces = editable(p, start, end)
  // Keep unchanged runs on either side, including their formatting and anchors.
  let first = 0
  let last = pieces.length - 1
  const fragment = (item: Piece) =>
    item.text.slice(Math.max(0, start - item.start), end - item.start)
  while (first < last) {
    const prefix = fragment(pieces[first])
    if (!value.startsWith(prefix)) break
    value = value.slice(prefix.length)
    first++
  }
  while (last > first) {
    const suffix = fragment(pieces[last])
    if (!value.endsWith(suffix)) break
    value = value.slice(0, value.length - suffix.length)
    last--
  }
  for (let i = first; i <= last; i++) {
    const item = pieces[i]
    const { text, node } = item
    setText(
      node,
      text.slice(0, Math.max(0, start - item.start)) +
        (i === first ? value : '') +
        text.slice(end - item.start)
    )
  }
}

// Split only the two boundary runs. Preserve all sibling field codes,
// proofing marks, hyperlink parents and run properties.
function splitAt(p: Element, at: number) {
  const hit = content(p).pieces.find((item) => item.start <= at && item.end > at)
  if (!hit) return
  const run = parentOf(hit.node)!
  const left = hit.text.slice(0, at - hit.start)
  if (
    !left &&
    !children(run).some(
      (c) =>
        c.localName !== 'rPr' &&
        c !== hit.node &&
        Array.from(run.childNodes).indexOf(c) < Array.from(run.childNodes).indexOf(hit.node)
    )
  )
    return
  const right = run.cloneNode(false) as Element
  const style = first(run, 'rPr')
  if (style) right.appendChild(style.cloneNode(true))
  if (left) {
    const suffix = hit.node.cloneNode(true) as Element
    setText(suffix, hit.text.slice(left.length))
    setText(hit.node, left)
    right.appendChild(suffix)
  }
  let next: Node | null = left ? hit.node.nextSibling : hit.node
  while (next) {
    const child = next
    next = child.nextSibling
    right.appendChild(child)
  }
  run.parentNode!.insertBefore(right, run.nextSibling)
}
export function isolate(p: Element, start: number, end: number) {
  editable(p, start, end)
  splitAt(p, end)
  splitAt(p, start)
  return [...new Set(selected(p, start, end).map((item) => parentOf(item.node)!))]
}

const schema = z.strictObject({
  bold: z.boolean().optional(),
  strike: z.boolean().optional(),
  vertical: z.enum(['baseline', 'superscript', 'subscript']).optional(),
  highlight: z
    .enum([
      'yellow',
      'green',
      'red',
      'cyan',
      'magenta',
      'blue',
      'darkBlue',
      'darkCyan',
      'darkGreen',
      'darkMagenta',
      'darkRed',
      'darkYellow',
      'darkGray',
      'lightGray',
      'black',
      'white',
      'none'
    ])
    .optional(),
  italic: z.boolean().optional(),
  underline: z.boolean().optional(),
  color: rgb.optional(),
  fontSize: z.number().positive().max(1638).optional(),
  fontFamily: z.string().trim().min(1).optional()
})
export function format(p: Element, start: number, end: number, style: TextStyle) {
  const input = schema.safeParse(style)
  if (!input.success || !Object.keys(input.data).length)
    throw invalidOptions('INVALID_TEXT_STYLE', 'TextStyle', input.error)
  for (const run of isolate(p, start, end)) writeProperties(prop(run, 'rPr', true), input.data)
}
export function formatProperties(r: Element, style: TextStyle) {
  const input = schema.safeParse(style)
  if (!input.success) throw invalidOptions('INVALID_TEXT_STYLE', 'TextStyle', input.error)
  writeProperties(r, input.data)
}
function writeProperties(r: Element, v: z.output<typeof schema>) {
  if (v.fontFamily)
    for (const k of ['ascii', 'hAnsi', 'eastAsia', 'cs']) put(prop(r, 'rFonts'), k, v.fontFamily)
  if (v.bold !== undefined) put(prop(r, 'b'), 'val', v.bold ? 1 : 0)
  if (v.italic !== undefined) put(prop(r, 'i'), 'val', v.italic ? 1 : 0)
  if (v.strike !== undefined) put(prop(r, 'strike'), 'val', +v.strike)
  if (v.vertical) put(prop(r, 'vertAlign'), 'val', v.vertical)
  if (v.highlight) put(prop(r, 'highlight'), 'val', v.highlight)
  if (v.color) {
    const color = prop(r, 'color')
    color.removeAttributeNS(W, 'themeColor')
    put(color, 'val', v.color.slice(1))
  }
  if (v.fontSize)
    for (const key of ['sz', 'szCs']) put(prop(r, key), 'val', Math.round(v.fontSize * 2))
  if (v.underline !== undefined) put(prop(r, 'u'), 'val', v.underline ? 'single' : 'none')
}
function properties(r?: Element) {
  const result: TextStyle = {}
  if (!r) return result
  const val = (key: string) => attr(first(r, key), 'val')
  if (first(r, 'b')) result.bold = !['0', 'false', 'off'].includes(val('b'))
  if (first(r, 'i')) result.italic = !['0', 'false', 'off'].includes(val('i'))
  if (first(r, 'strike')) result.strike = !['0', 'false', 'off'].includes(val('strike'))
  if (val('vertAlign')) result.vertical = schema.shape.vertical.safeParse(val('vertAlign')).data
  if (val('highlight')) result.highlight = schema.shape.highlight.safeParse(val('highlight')).data
  if (first(r, 'u')) result.underline = val('u') !== 'none'
  if (/^[0-9a-f]{6}$/i.test(val('color'))) result.color = '#' + val('color')
  if (val('sz')) result.fontSize = Number(val('sz')) / 2
  const font = attr(first(r, 'rFonts'), 'eastAsia') || attr(first(r, 'rFonts'), 'ascii')
  if (font) result.fontFamily = font
  return result
}
export function textStyle(
  doc: WordPackage,
  p: Element,
  start: number,
  end: number,
  effective: boolean
) {
  const styles = effective && doc.has('word/styles.xml') ? doc.root('word/styles.xml') : undefined
  const lookup = styles
    ? new Map(children(styles, 'style').map((v) => [attr(v, 'styleId'), v]))
    : new Map<string, Element>()
  const layer = (key: string) => {
    const value: TextStyle = {}
    const visited = new Set<string>()
    while (key && !visited.has(key)) {
      visited.add(key)
      const st = lookup.get(key)
      Object.assign(value, { ...properties(first(st, 'rPr')), ...value })
      key = attr(first(st, 'basedOn'), 'val')
    }
    return value
  }
  const defaultId = Array.from(lookup.values()).find(
    (e) => attr(e, 'type') === 'paragraph' && attr(e, 'default') === '1'
  )
  const base = {
    ...properties(first(first(first(styles, 'docDefaults'), 'rPrDefault'), 'rPr')),
    ...layer(attr(first(first(p, 'pPr'), 'pStyle'), 'val') || attr(defaultId, 'styleId'))
  }
  const selectedStyles = selected(p, start, end).map(({ node }) => {
    const r = first(parentOf(node)!, 'rPr')
    return { ...base, ...layer(attr(first(r, 'rStyle'), 'val')), ...properties(r) }
  })
  const common = selectedStyles[0] ?? {}
  for (const key of Object.keys(common) as (keyof TextStyle)[])
    if (selectedStyles.some((s) => s[key] !== common[key])) delete common[key]
  return Object.freeze(common)
}
export function setParagraphStyle(p: Element, name: string | null) {
  if (name !== null && (typeof name !== 'string' || !name)) throw new DocumentError('INVALID_STYLE')
  const pr = prop(p, 'pPr', true)
  if (name) put(prop(pr, 'pStyle', true), 'val', name)
  else remove(first(pr, 'pStyle'))
}
