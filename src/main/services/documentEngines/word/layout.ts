import { z } from 'zod'
import { DocumentError } from '../runtime/file'
import { rgb } from '../runtime/options'
import {
  add,
  all,
  appendText,
  attr,
  children,
  first,
  prop,
  put,
  remove,
  W,
  wordType,
  R,
  type WordPackage
} from './package'
import type { CellLayout, ParagraphLayout, RowLayout } from './index'
const points = z
  .number()
  .min(0)
  .max(1584)
  .transform((n) => Math.round(n * 20))
const toggle = z.boolean().optional()
const paragraph = z.strictObject({
  align: z.enum(['left', 'right', 'center', 'both']).optional(),
  beforePt: points.optional(),
  afterPt: points.optional(),
  lineSpacing: z.number().positive().max(100).optional(),
  leftPt: points.optional(),
  rightPt: points.optional(),
  firstLinePt: points.optional(),
  hangingPt: points.optional(),
  keepNext: toggle,
  keepLines: toggle,
  pageBreakBefore: toggle
})
export function setParagraph(node: Element, options: ParagraphLayout) {
  const v = paragraph.safeParse(options).data
  if (!v || (v.firstLinePt !== undefined && v.hangingPt !== undefined))
    throw new DocumentError('INVALID_LAYOUT')
  const pr = prop(node, 'pPr', true)
  for (const k of ['keepNext', 'keepLines', 'pageBreakBefore'] as const)
    if (v[k] !== undefined) put(prop(pr, k), 'val', Number(v[k]))
  for (const k of ['before', 'after'] as const) {
    const n = v[(k + 'Pt') as 'beforePt' | 'afterPt']
    if (n !== undefined) put(prop(pr, 'spacing'), k, n)
  }
  if (v.lineSpacing) {
    const s = prop(pr, 'spacing')
    put(s, 'lineRule', 'auto')
    put(s, 'line', Math.round(v.lineSpacing * 240))
  }
  for (const [k, n] of Object.entries({
    left: v.leftPt,
    right: v.rightPt,
    firstLine: v.firstLinePt,
    hanging: v.hangingPt
  }))
    if (n !== undefined) {
      const ind = prop(pr, 'ind')
      if (k === 'firstLine' || k === 'hanging')
        ind.removeAttributeNS(W, k === 'firstLine' ? 'hanging' : 'firstLine')
      put(ind, k, n)
    }
  if (v.align) put(prop(pr, 'jc'), 'val', v.align)
}
const sides = ['top', 'left', 'bottom', 'right'] as const
const border = z.union([
  z.literal(false),
  z.strictObject({
    color: rgb.optional(),
    widthPt: z.number().min(0.25).max(12).optional(),
    style: z.enum(['single', 'double', 'dotted', 'dashed']).optional()
  })
])
const cell = z.strictObject({
  fill: rgb.optional(),
  vertical: z.enum(['top', 'center', 'bottom']).optional(),
  paddingPt: points.optional(),
  borders: z.partialRecord(z.enum(sides), border).optional()
})
export function setCell(tc: Element, options: CellLayout) {
  const v = cell.safeParse(options).data
  if (!v) throw new DocumentError('INVALID_CELL_LAYOUT')
  const pr = prop(tc, 'tcPr', true)
  for (const side of sides) {
    const b = v.borders?.[side]
    if (b === undefined) continue
    const parent = prop(pr, 'tcBorders')
    remove(first(parent, side))
    add(
      parent,
      side,
      b
        ? {
            val: b.style ?? 'single',
            sz: Math.round(8 * (b.widthPt ?? 0.5)),
            color: b.color?.slice(1) ?? 'auto'
          }
        : { val: 'nil' }
    )
  }
  if (v.fill) put(prop(pr, 'shd'), 'fill', v.fill.slice(1))
  if (v.paddingPt !== undefined)
    for (const side of sides) {
      const edge = prop(prop(pr, 'tcMar'), side)
      put(edge, 'w', v.paddingPt)
      put(edge, 'type', 'dxa')
    }
  if (v.vertical) put(prop(pr, 'vAlign'), 'val', v.vertical)
}
export function setRow(tr: Element, options: RowLayout) {
  const v = z
    .strictObject({ heightPt: points.optional(), repeatHeader: toggle, keepTogether: toggle })
    .safeParse(options).data
  if (!v) throw new DocumentError('INVALID_ROW_LAYOUT')
  const pr = prop(tr, 'trPr', true)
  if (v.keepTogether !== undefined) put(prop(pr, 'cantSplit'), 'val', +v.keepTogether)
  if (v.heightPt !== undefined) put(prop(pr, 'trHeight'), 'val', v.heightPt)
  if (v.repeatHeader !== undefined) put(prop(pr, 'tblHeader'), 'val', +v.repeatHeader)
}
export function widths(tbl: Element, values: readonly number[]) {
  const grid = first(tbl, 'tblGrid')
  const sizes = z.array(points).safeParse(values).data
  if (!grid || !sizes || sizes.includes(0) || sizes.length !== children(grid, 'gridCol').length)
    throw new DocumentError('INVALID_WIDTHS')
  const pr = prop(tbl, 'tblPr', true)
  put(prop(pr, 'tblW'), 'type', 'dxa')
  put(
    prop(pr, 'tblW'),
    'w',
    sizes.reduce((a, b) => a + b, 0)
  )
  put(prop(pr, 'tblLayout'), 'type', 'fixed')
  children(grid, 'gridCol').forEach((e, i) => put(e, 'w', sizes[i]))
  for (const row of children(tbl, 'tr')) {
    let i = Number(attr(first(first(row, 'trPr'), 'gridBefore'), 'val'))
    for (const tc of children(row, 'tc')) {
      const span = Number(attr(first(first(tc, 'tcPr'), 'gridSpan'), 'val')) || 1
      const w = prop(prop(tc, 'tcPr', true), 'tcW', true)
      put(w, 'type', 'dxa')
      put(
        w,
        'w',
        sizes.slice(i, i + span).reduce((a, b) => a + b, 0)
      )
      i += span
    }
  }
}
export function merge(tbl: Element, top: number, left: number, bottom: number, right: number) {
  const rows = children(tbl, 'tr')
  const n = children(first(tbl, 'tblGrid') ?? tbl, 'gridCol').length
  if (
    ![top, left, bottom, right].every(Number.isSafeInteger) ||
    top < 1 ||
    left < 1 ||
    bottom < top ||
    right < left ||
    bottom > rows.length ||
    right > n
  )
    throw new DocumentError('INVALID_RANGE')
  const region = rows.slice(top - 1, bottom).map((tr) => children(tr, 'tc'))
  if (
    region.some(
      (cells) =>
        cells.length !== n ||
        cells.some((c) => ['vMerge', 'gridSpan', 'hMerge'].some((k) => first(first(c, 'tcPr'), k)))
    )
  )
    throw new DocumentError('MERGED_RANGE')
  const anchor = region[0][left - 1]
  for (const row of region) {
    const base = row[left - 1]
    const pr = prop(base, 'tcPr', true)
    const cells = row.slice(left - 1, right)
    if (right > left) {
      const total = cells.reduce(
        (sum, c) => sum + Number(attr(first(first(c, 'tcPr'), 'tcW'), 'w')),
        0
      )
      if (total) put(prop(pr, 'tcW'), 'w', total)
      add(pr, 'gridSpan', { val: cells.length })
    }
    if (bottom > top) add(pr, 'vMerge', { val: base === anchor ? 'restart' : 'continue' })
    for (const tc of cells) {
      if (tc === anchor) continue
      for (const child of children(tc)) if (child.localName !== 'tcPr') anchor.appendChild(child)
      if (base !== tc) remove(tc)
      else add(tc, 'p')
    }
  }
}
export function list(doc: WordPackage, kind: 'decimal' | 'bullet') {
  if (!['decimal', 'bullet'].includes(kind)) throw new DocumentError('INVALID_LIST')
  const path = 'word/numbering.xml'
  if (!doc.has(path)) doc.register(path, wordType('numbering'), R + '/numbering')
  const root = doc.root(path, '<w:numbering xmlns:w="' + W + '"/>')
  doc.edit(path)
  const next = (tag: string, key: string) =>
    children(root, tag).reduce((m, n) => Math.max(m, Number(attr(n, key)) || 0), 0) + 1
  const id = next('num', 'numId'),
    abstractNumId = next('abstractNum', 'abstractNumId')
  const def = add(root, 'abstractNum', { abstractNumId }, first(root, 'num') ?? null)
  add(def, 'multiLevelType', { val: 'multilevel' })
  for (let i = 0; i < 9; i++) {
    const level = add(def, 'lvl', { ilvl: i })
    add(level, 'start', { val: 1 })
    add(level, 'numFmt', { val: kind })
    add(level, 'lvlText', {
      val:
        kind === 'bullet'
          ? '•'
          : Array.from({ length: i + 1 }, (_, j) => '%' + (j + 1) + '.').join('')
    })
    add(add(level, 'pPr'), 'ind', { left: 720 * (i + 1), hanging: 360 })
  }
  add(add(root, 'num', { numId: id }), 'abstractNumId', { val: abstractNumId })
  return id
}
export function bookmark(doc: WordPackage, p: Element, name: string) {
  if (
    !/^[\p{L}_][\p{L}\p{N}_]{0,39}$/u.test(name) ||
    all(doc.body, 'bookmarkStart').some((e) => attr(e, 'name') === name)
  )
    throw new DocumentError('INVALID_BOOKMARK')
  const id =
    all(doc.body, 'bookmarkStart').reduce((m, n) => Math.max(m, Number(attr(n, 'id')) || 0), 0) + 1
  add(p, 'bookmarkStart', { name, id }, children(p).find((e) => e.localName !== 'pPr') ?? null)
  add(p, 'bookmarkEnd', { id })
}
export function field(p: Element, instr: string, text: string) {
  add(add(p, 'r'), 'fldChar', { fldCharType: 'begin', dirty: 1 })
  add(add(p, 'r'), 'instrText').textContent = instr
  add(add(p, 'r'), 'fldChar', { fldCharType: 'separate' })
  appendText(p, text)
  add(add(p, 'r'), 'fldChar', { fldCharType: 'end' })
}

function simpleGrid(table: Element) {
  const grid = first(table, 'tblGrid')
  const columns = grid && children(grid, 'gridCol')
  const rows = children(table, 'tr')
  if (
    !grid ||
    !columns?.length ||
    rows.some(
      (row) =>
        children(row, 'tc').length !== columns.length ||
        children(row, 'tc').some((cell) =>
          ['gridSpan', 'vMerge', 'hMerge'].some((key) => first(first(cell, 'tcPr'), key))
        )
    )
  )
    throw new DocumentError('UNSUPPORTED_GRID')
  return { grid, columns, rows }
}
export function column(table: Element, index: number, values?: readonly string[]) {
  const { grid, columns, rows } = simpleGrid(table)
  if (
    !Number.isInteger(index) ||
    index < 1 ||
    index > columns.length + (values ? 1 : 0) ||
    (!values && columns.length === 1)
  )
    throw new DocumentError('INVALID_COLUMN')
  if (values && (values.length !== rows.length || values.some((s) => typeof s !== 'string')))
    throw new DocumentError('INVALID_COLUMN')
  const i = index - 1,
    ref = columns[i] ?? columns[i - 1]
  if (values) grid.insertBefore(ref.cloneNode(true), columns[i] ?? null)
  else remove(ref)
  for (const [r, row] of rows.entries()) {
    const cells = children(row, 'tc')
    if (!values) {
      remove(cells[i])
      continue
    }
    const tc = add(row, 'tc', {}, cells[i] ?? null)
    const pr = first(cells[i] ?? cells[i - 1], 'tcPr')
    if (pr) tc.appendChild(pr.cloneNode(true))
    appendText(add(tc, 'p'), values[r])
  }
  const w = first(first(table, 'tblPr'), 'tblW')
  if (w && attr(w, 'type') === 'dxa')
    put(
      w,
      'w',
      children(grid, 'gridCol').reduce((sum, c) => sum + Number(attr(c, 'w')), 0)
    )
}
export function splitCell(table: Element, row: Element, cell: Element) {
  const pr = first(cell, 'tcPr')
  const span = Number(attr(first(pr, 'gridSpan'), 'val')) || 1
  const vertical = first(pr, 'vMerge')
  if (!pr || (!vertical && span === 1) || (vertical && attr(vertical, 'val') !== 'restart'))
    throw new DocumentError('NOT_MERGE_ANCHOR')
  const rows = children(table, 'tr')
  const cols = children(first(table, 'tblGrid') ?? table, 'gridCol')
  const width = (e: Element) => Number(attr(first(first(e, 'tcPr'), 'gridSpan'), 'val')) || 1
  const offset = children(row, 'tc')
    .slice(0, children(row, 'tc').indexOf(cell))
    .reduce((n, e) => n + width(e), 0)
  if (offset + span > cols.length) throw new DocumentError('UNSUPPORTED_GRID')
  const affected = [cell]
  if (vertical)
    for (const tr of rows.slice(rows.indexOf(row) + 1)) {
      let i = 0
      const target = children(tr, 'tc').find((c) => {
        const hit = i === offset
        i += width(c)
        return hit
      })
      const merge = target && first(first(target, 'tcPr'), 'vMerge')
      if (!merge || attr(merge, 'val') === 'restart') break
      if (!target || width(target) !== span) throw new DocumentError('UNSUPPORTED_GRID')
      affected.push(target)
    }
  for (const tc of affected) {
    const style = first(tc, 'tcPr')!
    remove(first(style, 'gridSpan'))
    remove(first(style, 'vMerge'))
    const before = tc.nextSibling
    for (let j = 0; j < span; j++) {
      const dest = j === 0 ? tc : add(tc.parentNode as Element, 'tc', {}, before)
      if (j) {
        dest.appendChild(style.cloneNode(true))
        add(dest, 'p')
      }
      const w = prop(first(dest, 'tcPr')!, 'tcW', true)
      put(w, 'type', 'dxa')
      put(w, 'w', attr(cols[offset + j], 'w') || 0)
    }
  }
}
