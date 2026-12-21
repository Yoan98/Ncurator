import type { PDFDocument, PDFObject, PDFPage } from 'mupdf'
import { DocumentError } from '../runtime/file'
import { backend, bounds } from './native'
import type { Bounds, FieldKind } from './index'

function ensure(doc: PDFDocument, node: PDFObject, key: string, array = false) {
  if (node.get(key).isNull()) node.put(key, array ? doc.newArray() : doc.newDictionary())
  return node.get(key)
}
function prepare(doc: PDFDocument) {
  const form = ensure(doc, doc.getTrailer().get('Root'), 'AcroForm')
  if (!form.get('XFA').isNull()) throw new DocumentError('UNSUPPORTED_FORM')
  const fonts = ensure(doc, ensure(doc, form, 'DR'), 'Font')
  if (fonts.get('Helv').isNull())
    fonts.put(
      'Helv',
      doc.addObject({
        Type: 'Font',
        Subtype: 'Type1',
        BaseFont: 'Helvetica',
        Encoding: 'WinAnsiEncoding'
      })
    )
  return ensure(doc, form, 'Fields', true)
}
function widget(doc: PDFDocument, page: PDFPage, area: Bounds) {
  const api = backend()
  const rect = api.Rect.transform(bounds(area), api.Matrix.invert(page.getTransform()))
  return doc.addObject({
    Type: 'Annot',
    Subtype: 'Widget',
    P: page.getObject(),
    F: 4,
    Rect: rect,
    BS: { W: 1, S: 'S' },
    MK: { BC: [0.3], BG: [1] }
  })
}
function appearances(doc: PDFDocument, node: PDFObject, area: Bounds, key: string) {
  const { width: w, height: h } = area
  const appearance = (mark: string) =>
    doc.addStream('0 G 0.8 w 0.5 0.5 ' + (w - 1) + ' ' + (h - 1) + ' re S ' + mark, {
      Type: 'XObject',
      Subtype: 'Form',
      BBox: [0, 0, w, h],
      Resources: {}
    })
  node.put('AP', {
    N: {
      Off: appearance(''),
      [key]: appearance(
        [w * 0.2, h * 0.55, 'm', w * 0.43, h * 0.25, 'l', w * 0.82, h * 0.8, 'l 2 w S'].join(' ')
      )
    }
  })
  node.put('AS', 'Off')
}
export function createField(
  doc: PDFDocument,
  page: PDFPage,
  name: string,
  kind: FieldKind,
  area: Bounds,
  choices?: readonly string[]
) {
  if (
    !name.trim() ||
    name.includes('.') ||
    !['text', 'multiline', 'checkbox', 'dropdown'].includes(kind)
  )
    throw new DocumentError('INVALID_FIELD')
  if (kind === 'dropdown' && (!choices?.length || choices.some((v) => typeof v !== 'string')))
    throw new DocumentError('INVALID_CHOICES')
  bounds(area)
  const fields = prepare(doc)
  const field = widget(doc, page, area)
  field.put('T', doc.newString(name))
  field.put('DA', doc.newString('/Helv 11 Tf 0 g'))
  if (kind === 'checkbox') {
    field.put('FT', 'Btn')
    field.put('V', 'Off')
    appearances(doc, field, area, 'Yes')
  } else if (kind === 'dropdown') {
    field.put('FT', 'Ch')
    field.put('Ff', backend().PDFWidget.CH_FIELD_IS_COMBO)
    field.put(
      'Opt',
      choices!.map((v) => doc.newString(v))
    )
  } else {
    field.put('FT', 'Tx')
    if (kind === 'multiline') field.put('Ff', backend().PDFWidget.TX_FIELD_IS_MULTILINE)
  }
  fields.push(field)
  ensure(doc, page.getObject(), 'Annots', true).push(field)
}
export function radio(
  doc: PDFDocument,
  page: PDFPage,
  name: string,
  options: readonly { value: string; bounds: Bounds }[]
) {
  if (
    !name.trim() ||
    name.includes('.') ||
    options.length < 2 ||
    new Set(options.map((e) => e.value)).size !== options.length
  )
    throw new DocumentError('INVALID_FIELD')
  for (const item of options) {
    if (!item.value || item.value === 'Off') throw new DocumentError('INVALID_CHOICES')
    bounds(item.bounds)
  }
  const fields = prepare(doc)
  const group = doc.addObject({
    FT: 'Btn',
    Ff: backend().PDFWidget.BTN_FIELD_IS_RADIO,
    T: doc.newString(name),
    V: 'Off',
    Kids: []
  })
  for (const item of options) {
    const child = widget(doc, page, item.bounds)
    child.put('Parent', group)
    appearances(doc, child, item.bounds, item.value)
    group.get('Kids').push(child)
    ensure(doc, page.getObject(), 'Annots', true).push(child)
  }
  fields.push(group)
}
