import { z } from 'zod'
import { DocumentError } from '../runtime/file'
import {
  W,
  W14,
  add,
  all,
  appendText,
  attr,
  children,
  first,
  put,
  remove,
  type WordPackage
} from './package'
import type { ControlOptions } from './index'

const field = z.strictObject({
  kind: z.enum(['text', 'date', 'checkbox', 'dropdown']),
  tag: z.string().trim().min(1),
  choices: z.array(z.string()).nonempty().optional(),
  value: z.union([z.string(), z.boolean()]).optional()
})
const checkBox = (node: Element) => first(node, 'sdtPr')?.getElementsByTagNameNS(W14, 'checkbox')[0]
export function readControl(node: Element) {
  const pr = first(node, 'sdtPr')!
  const box = checkBox(node)
  const menu = first(pr, 'dropDownList') ?? first(pr, 'comboBox')
  const date = first(pr, 'date')
  const kind = box
    ? 'checkbox'
    : date
      ? 'date'
      : menu
        ? 'dropdown'
        : first(pr, 'text')
          ? 'text'
          : 'other'
  const choices = menu
    ? children(menu, 'listItem').map((x) => attr(x, 'displayText') || attr(x, 'value'))
    : []
  const checked = box?.getElementsByTagNameNS(W14, 'checked')[0]?.getAttributeNS(W14, 'val')
  const value = box
    ? ['true', '1', 'on'].includes(checked || '')
    : first(pr, 'showingPlcHdr')
      ? ''
      : attr(date, 'fullDate').slice(0, 10) ||
        all(first(node, 'sdtContent') ?? node, 't')
          .map((t) => t.textContent)
          .join('')
  return { tag: attr(first(pr, 'tag'), 'val'), kind, choices, value }
}
function checkProperty(box: Element, name: string, value: string) {
  const element =
    box.getElementsByTagNameNS(W14, name)[0] ??
    box.appendChild(box.ownerDocument!.createElementNS(W14, 'w14:' + name))
  element.setAttributeNS(W14, 'w14:val', value)
  return element
}
export function fill(node: Element, value: string | boolean) {
  const { kind, choices } = readControl(node)
  const pr = first(node, 'sdtPr'),
    body = first(node, 'sdtContent')
  if (
    !pr ||
    !body ||
    kind === 'other' ||
    first(pr, 'dataBinding') ||
    ['contentLocked', 'sdtContentLocked'].includes(attr(first(pr, 'lock'), 'val'))
  )
    throw new DocumentError('UNSUPPORTED_CONTROL')
  const target = first(body, 'p') ?? body
  if (
    (target !== body && children(body).length !== 1) ||
    children(target).some((e) => !['r', 'pPr'].includes(e.localName)) ||
    children(target, 'r').some((r) =>
      children(r).some((e) => !['rPr', 't', 'br', 'tab'].includes(e.localName))
    )
  )
    throw new DocumentError('COMPLEX_CONTROL')
  let text = String(value)
  if (kind === 'checkbox') {
    if (typeof value !== 'boolean') throw new DocumentError('INVALID_CONTROL_VALUE')
    const box = checkBox(node)!
    checkProperty(box, 'checked', value ? '1' : '0')
    const state = box.getElementsByTagNameNS(W14, value ? 'checkedState' : 'uncheckedState')[0]
    text = String.fromCharCode(
      parseInt(state?.getAttributeNS(W14, 'val') || (value ? '2612' : '2610'), 16)
    )
  } else {
    if (typeof value !== 'string' || (kind === 'dropdown' && !choices.includes(value)))
      throw new DocumentError('INVALID_CONTROL_VALUE')
    if (kind === 'date' && value === '') {
      first(pr, 'date')!.removeAttributeNS(W, 'fullDate')
    } else if (kind === 'date') {
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
        !Number.isFinite(Date.parse(value)) ||
        new Date(value).toISOString().slice(0, 10) !== value
      )
        throw new DocumentError('INVALID_DATE')
      const date = first(pr, 'date')!
      const fmt = attr(first(date, 'dateFormat'), 'val')
      if (
        fmt &&
        (!/yyyy/.test(fmt) ||
          /MMM|ddd|[a-zA-Z]/.test(fmt.replace(/yyyy|M{1,2}(?!M)|d{1,2}(?!d)/g, '')))
      )
        throw new DocumentError('UNSUPPORTED_DATE_FORMAT')
      put(date, 'fullDate', value + 'T00:00:00Z')
      if (fmt)
        text = fmt.replace(
          /yyyy|MM|dd|M|d/g,
          (key) =>
            ({
              yyyy: value.slice(0, 4),
              MM: value.slice(5, 7),
              dd: value.slice(8),
              M: String(+value.slice(5, 7)),
              d: String(+value.slice(8))
            })[key]!
        )
    }
  }
  const old = children(target, 'r')
  const style = first(old[0], 'rPr')
  const r = appendText(target, text)
  if (style) r.insertBefore(style.cloneNode(true), r.firstChild)
  old.forEach(remove)
  remove(first(pr, 'showingPlcHdr'))
}
export function createControl(doc: WordPackage, p: Element, options: ControlOptions) {
  const data = field.safeParse(options).data
  if (!data || (data.kind === 'dropdown' && !data.choices))
    throw new DocumentError('INVALID_CONTROL')
  const id =
    all(doc.body, 'sdtPr').reduce(
      (m, pr) => Math.max(m, Number(attr(first(pr, 'id'), 'val')) || 0),
      0
    ) + 1
  const sdt = add(p, 'sdt')
  try {
    const pr = add(sdt, 'sdtPr')
    add(pr, 'alias', { val: data.tag })
    add(pr, 'id', { val: id })
    add(pr, 'tag', { val: data.tag })
    if (data.kind === 'checkbox') {
      const box = pr.appendChild(pr.ownerDocument!.createElementNS(W14, 'w14:checkbox'))
      checkProperty(box, 'checked', '0')
      checkProperty(box, 'checkedState', '2612')
      checkProperty(box, 'uncheckedState', '2610')
    } else if (data.kind === 'date') add(add(pr, 'date'), 'dateFormat', { val: 'yyyy-MM-dd' })
    else if (data.kind === 'dropdown') {
      const list = add(pr, 'dropDownList')
      for (const value of data.choices!) add(list, 'listItem', { displayText: value, value })
    } else add(pr, 'text')
    add(sdt, 'sdtContent')
    fill(sdt, data.value ?? (data.kind === 'checkbox' ? false : (data.choices?.[0] ?? '')))
    return sdt
  } catch (e) {
    remove(sdt)
    throw e
  }
}
