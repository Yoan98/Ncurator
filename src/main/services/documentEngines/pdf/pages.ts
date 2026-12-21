import type { PDFDocument, PDFObject, PDFGraftMap } from 'mupdf'
import { DocumentError } from '../runtime/file'
import { backend, snapshot } from './native'
import type { State } from './state'

function entries(list: PDFObject) {
  return Array.from({ length: list.length }, (_, i) => list.get(i))
}
function fieldsFor(doc: PDFDocument, order: readonly number[]) {
  const form = doc.getTrailer().get('Root', 'AcroForm')
  if (form.isNull()) return
  if (!form.get('XFA').isNull() || !form.get('CO').isNull())
    throw new DocumentError('UNSUPPORTED_FORM')
  const widgets = new Set(
    order.flatMap((i) =>
      entries(doc.findPage(i).get('Annots'))
        .filter((a) => a.get('Subtype').asName() === 'Widget')
        .map((w) => w.asIndirect())
    )
  )
  const seen = new Set<number>()
  const commits: Array<() => void> = []
  function retain(node: PDFObject): boolean {
    const id = node.asIndirect()
    if (!id || seen.has(id)) throw new DocumentError('UNSUPPORTED_FORM')
    seen.add(id)
    if (node.get('Subtype').asName() === 'Widget') return widgets.delete(id)
    const children = entries(node.get('Kids')).filter(retain)
    if (!children.length) return false
    commits.push(() => node.put('Kids', children))
    return true
  }
  const fields = entries(form.get('Fields')).filter(retain)
  if (widgets.size) throw new DocumentError('UNREGISTERED_WIDGET')
  return () => {
    for (const update of commits) update()
    form.put('Fields', fields)
    doc.getTrailer().get('Root').put('AcroForm', form)
  }
}

// MuPDF rewrites internal destinations and outlines. The field tree is not a
// page resource and must be reattached, pruning widgets on excluded pages.
export function arrange(doc: PDFDocument, order: readonly number[]) {
  if (!order.length || new Set(order).size !== order.length)
    throw new DocumentError('INVALID_ORDER')
  const restore = fieldsFor(doc, order)
  doc.rearrangePages([...order])
  restore?.()
}
export function extract(state: State, order: readonly number[]) {
  if (!state.editable) throw new DocumentError('UNSUPPORTED_WRITE')
  for (const i of order) state.at(i)
  const copy = new (backend().PDFDocument)(state.bytes())
  try {
    arrange(
      copy,
      order.map((i) => i - 1)
    )
    return snapshot(copy)
  } finally {
    copy.destroy()
  }
}

function duplicateDictionary(
  doc: PDFDocument,
  source: PDFObject,
  exclude: string[],
  map?: PDFGraftMap
) {
  const node = doc.newDictionary()
  source.forEach((value, key) => {
    if (!exclude.includes(String(key))) node.put(key, map ? map.graftObject(value) : value)
  })
  return node
}
export function copyPage(
  doc: PDFDocument,
  origin: PDFDocument,
  from: number,
  at: number,
  prefix?: string
) {
  const source = origin.findPage(from)
  const external = doc !== origin
  if (
    external &&
    ['AA', 'AF', 'B', 'PresSteps', 'SeparationInfo'].some((key) => !source.get(key).isNull())
  )
    throw new DocumentError('UNSUPPORTED_PAGE_COPY')
  const annots = entries(source.get('Annots'))
  const fields = doc.getTrailer().get('Root', 'AcroForm', 'Fields')
  const existing = new Set(entries(fields).map((f) => f.get('T').asString()))
  for (const a of annots) {
    const kind = a.get('Subtype').asName()
    if (kind === 'Widget') {
      const name = a.get('T').asString()
      if (
        external ||
        !prefix ||
        !name ||
        fields.isNull() ||
        existing.has(prefix + name) ||
        !a.get('Parent').isNull() ||
        a.get('FT').asName() !== 'Tx'
      )
        throw new DocumentError('UNSUPPORTED_FORM_COPY')
    } else if (
      !['Text', 'Link', 'Highlight', 'Popup', 'Square', 'Underline', 'FreeText'].includes(kind) ||
      !a.get('IRT').isNull() ||
      (external &&
        (!a.get('Dest').isNull() ||
          !a.get('AA').isNull() ||
          (!a.get('A').isNull() &&
            (a.get('A', 'S').asName() !== 'URI' || !a.get('A', 'Next').isNull())) ||
          ['Parent', 'Popup'].some(
            (key) =>
              !a.get(key).isNull() &&
              !annots.some((item) => item.asIndirect() === a.get(key).asIndirect())
          )))
    )
      throw new DocumentError('UNSUPPORTED_ANNOTATION_COPY')
  }
  // A single graft map keeps shared fonts, images and appearance streams shared.
  // Leave the source's page tree and document-level structure indices behind.
  const map = external ? doc.newGraftMap() : undefined
  try {
    const inherited = ['Resources', 'MediaBox', 'CropBox', 'Rotate']
    const clone = duplicateDictionary(
      doc,
      source,
      ['Parent', 'Annots', ...inherited, ...(external ? ['StructParents'] : [])],
      map
    )
    for (const key of inherited) {
      const value = source.getInheritable(key)
      if (!value.isNull()) clone.put(key, map ? map.graftObject(value) : value)
    }
    const page = doc.addObject(clone)
    const copies = annots.map((a) => {
      const c = duplicateDictionary(
        doc,
        a,
        ['P', 'NM', 'Parent', 'Popup', ...(external ? ['StructParent'] : [])],
        map
      )
      c.put('P', page)
      const obj = doc.addObject(c)
      if (a.get('Subtype').asName() === 'Widget') {
        c.put('T', doc.newString(prefix + a.get('T').asString()))
        // The copied field must own its appearance stream on the first edit.
        c.delete('AP')
        fields.push(obj)
      }
      return obj
    })
    for (const [i, a] of annots.entries()) {
      for (const key of ['Parent', 'Popup']) {
        const target = a.get(key).asIndirect()
        const index = target ? annots.findIndex((n) => n.asIndirect() === target) : -1
        if (index !== -1) copies[i].put(key, copies[index])
      }
    }
    if (copies.length) page.put('Annots', copies)
    doc.insertPage(at, page)
    const loaded = doc.loadPage(at)
    for (const w of loaded.getWidgets()) {
      w.setTextValue(w.getValue())
      w.update()
    }
    loaded.update()
    return page.asIndirect()
  } finally {
    map?.destroy()
  }
}
