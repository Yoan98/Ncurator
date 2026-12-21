import { parseColor } from '../runtime/options'
import type { PDFDocument, PDFObject, PDFPage, Matrix, Rect } from 'mupdf'
import { DocumentError } from '../runtime/file'
import type { Bounds, DrawTextOptions } from './index'

type Library = typeof import('mupdf')
let api: Library | undefined
export async function prepare() {
  api ??= await import('mupdf')
}
export function backend() {
  if (!api) throw new DocumentError('PDF_NOT_INITIALIZED')
  return api
}
export function writable(doc: PDFDocument) {
  if (
    !doc.hasPermission('edit') ||
    doc.needsPassword() ||
    doc.wasRepaired() ||
    !doc.getTrailer().get('Encrypt').isNull()
  )
    return false
  if (!doc.getTrailer().get('Root', 'Perms').isNull()) return false
  for (let i = 1; i < doc.countObjects(); i++) {
    const node = doc.newIndirect(i)
    if (
      node.get('FT').asName() === 'Sig' ||
      !node.get('ByteRange').isNull() ||
      node.get('Type').asName() === 'Sig'
    )
      return false
  }
  return true
}
export function snapshot(doc: PDFDocument) {
  const bytes = doc.saveToBuffer('garbage=1,compress')
  try {
    return new Uint8Array(bytes.asUint8Array())
  } finally {
    bytes.destroy()
  }
}
export function number(n: number, positive = false) {
  if (!Number.isFinite(n) || (positive && n <= 0)) throw new DocumentError('INVALID_BOUNDS')
  return String(Number(n.toFixed(6)))
}
export function bounds(box: Bounds): Rect {
  number(box.x)
  number(box.y)
  number(box.width, true)
  number(box.height, true)
  return [box.x, box.y, box.x + box.width, box.y + box.height]
}
export function color(value: string) {
  const hex = parseColor(value)
  return [1, 3, 5].map((n) => number(parseInt(hex.slice(n, n + 2), 16) / 255)).join(' ')
}
function dictionary(doc: PDFDocument, source: PDFObject) {
  const copy = doc.newDictionary()
  if (source.isDictionary()) source.forEach((v, k) => copy.put(k, v))
  return copy
}
// Never mutate a resource dictionary that can be shared by sibling pages.
export function resource(
  doc: PDFDocument,
  page: PDFObject,
  kind: 'Font' | 'XObject',
  value: PDFObject,
  name?: string
) {
  const root = dictionary(doc, page.getInheritable('Resources'))
  const group = dictionary(doc, root.get(kind))
  let n = 1
  while (!group.get('NC' + n).isNull()) n++
  const key = name ?? 'NC' + n
  group.put(key, value)
  root.put(kind, group)
  page.put('Resources', root)
  return key
}
export function streams(page: PDFObject) {
  const content = page.get('Contents')
  if (content.isNull()) return []
  if (content.isStream()) return [content]
  if (!content.isArray()) throw new DocumentError('INVALID_DOCUMENT')
  return Array.from({ length: content.length }, (_, i) => content.get(i))
}
export function replaceStream(doc: PDFDocument, page: PDFObject, index: number, bytes: Uint8Array) {
  const items = streams(page)
  items[index] = doc.addStream(bytes, {})
  page.put('Contents', items.length === 1 ? items[0] : items)
}
export function append(doc: PDFDocument, page: PDFPage, command: string, clip?: Bounds) {
  const node = page.getObject()
  const items = streams(node)
  const inv = backend().Matrix.invert(page.getTransform())
  const matrix = inv.map((v) => number(v)).join(' ')
  const crop = clip ? rectangle(clip) + ' W n\n' : ''
  const draw = 'q\n' + matrix + ' cm\n' + crop + command + '\nQ\n'
  // Enclose old graphics state so its transform or clipping path cannot
  // affect the next independent operation.
  node.put(
    'Contents',
    items.length
      ? [doc.addStream('q\n', {}), ...items, doc.addStream('\nQ\n' + draw, {})]
      : doc.addStream(draw, {})
  )
}
export function rectangle(box: Bounds) {
  bounds(box)
  return [box.x, box.y, box.width, box.height].map((n) => number(n)).join(' ') + ' re'
}
const fonts = new Map<string, InstanceType<Library['Font']>>()
export function glyphs(value: string, font?: Uint8Array) {
  if (!value || typeof value !== 'string' || /[\r\n]/u.test(value) || value.includes('\0'))
    throw new DocumentError('INVALID_TEXT')
  const api = backend()
  const family = 'zh-Hans'
  if (!fonts.has(family)) fonts.set(family, new api.Font(family))
  const face = font ? new api.Font('Embedded', font) : fonts.get(family)!
  let width = 0
  const encoded = Array.from(value, (char) => {
    const gid = face.encodeCharacter(char.codePointAt(0)!)
    if (!gid || gid > 65535) throw new DocumentError('MISSING_GLYPH', char)
    width += face.advanceGlyph(gid)
    return gid.toString(16).padStart(4, '0')
  }).join('')
  return { face, width, encoded: '<' + encoded + '>' }
}
// Subset a scratch font only. Subsetting the target document can alter
// unrelated original fonts and their ToUnicode mappings.
export function embed(doc: PDFDocument, page: PDFObject, run: ReturnType<typeof glyphs>) {
  const scratch = new (backend().PDFDocument)()
  try {
    const f = scratch.addFont(run.face)
    scratch.insertPage(
      -1,
      scratch.addPage(
        [0, 0, 100, 100],
        0,
        { Font: { F: f } },
        'BT /F 1 Tf ' + run.encoded + ' Tj ET'
      )
    )
    scratch.subsetFonts()
    return resource(doc, page, 'Font', doc.graftObject(f))
  } finally {
    scratch.destroy()
  }
}
export function drawText(doc: PDFDocument, page: PDFPage, value: string, options: DrawTextOptions) {
  const fontSize = options.fontSize
  number(fontSize, true)
  const { x, y } = options
  const run = glyphs(value, options.font)
  const fill = color(options.color ?? '#000000')
  const transform = [1, 0, 0, -1, x, y + fontSize].map((v) => number(v)).join(' ')
  const name = embed(doc, page.getObject(), run)
  append(
    doc,
    page,
    fill +
      ' rg\nBT /' +
      name +
      ' ' +
      number(fontSize) +
      ' Tf ' +
      transform +
      ' Tm ' +
      run.encoded +
      ' Tj ET',
    options.clip
  )
}
export function imageEntries(page: PDFObject) {
  const group = page.getInheritable('Resources').get('XObject')
  const entries: { name: string; image: PDFObject }[] = []
  if (!group.isNull())
    group.forEach((value, key) => {
      if (value.get('Subtype').asName() === 'Image')
        entries.push({ name: String(key), image: value })
    })
  return entries
}
export function placeImage(
  doc: PDFDocument,
  page: PDFPage,
  bytes: Uint8Array,
  box: Bounds,
  clip?: Bounds
) {
  bounds(box)
  const image = new (backend().Image)(bytes)
  const name = resource(doc, page.getObject(), 'XObject', doc.addImage(image))
  const matrix: Matrix = [box.width, 0, 0, -box.height, box.x, box.y + box.height]
  append(doc, page, matrix.map((v) => number(v)).join(' ') + ' cm /' + name + ' Do', clip)
}
