import { register } from './images'
import CFB from 'cfb'
import { readFile } from 'node:fs/promises'
import { join, posix } from 'node:path'
import { DocumentError, runtimeDirectory } from '../runtime/file'
import { add, children, main, relPath, R, remove, ancestor, type WordPackage } from './package'
const O = 'urn:schemas-microsoft-com:office:office',
  V = 'urn:schemas-microsoft-com:vml'
const formats = new Map([
  ['xlsx', ['Excel.Sheet.12', 'spreadsheetml.sheet']],
  ['docx', ['Word.Document.12', 'wordprocessingml.document']],
  ['pptx', ['PowerPoint.Show.12', 'presentationml.presentation']]
])
const stream = '\x01Ole10Native'
function pack(name: string, data: Uint8Array) {
  // OLE Package stores flags, zero-terminated label/source strings,
  // the temporary name and the length-prefixed native file.
  const cfb = CFB.utils.cfb_new({ CLSID: '0C00030000000000C000000000000046' })
  const label = Buffer.from(name.replace(/[^\x20-\x7e]/g, '_') + '\0')
  const flags = Buffer.from([0, 0, 3, 0])
  const size = (n: number) => {
    const b = Buffer.alloc(4)
    b.writeUInt32LE(n)
    return b
  }
  const payload = Buffer.concat([
    Buffer.from([2, 0]),
    label,
    label,
    flags,
    size(label.length),
    label,
    size(data.length),
    data
  ])
  CFB.utils.cfb_add(cfb, stream, Buffer.concat([size(payload.length), payload]))
  CFB.utils.cfb_add(cfb, '\x01Ole', Buffer.from('0100000200000000000000000000000000000000', 'hex'))
  return new Uint8Array(CFB.write(cfb, { type: 'buffer' }))
}
function unpack(bytes: Uint8Array) {
  const cfb = CFB.read(Buffer.from(bytes), { type: 'buffer' })
  const file = CFB.find(cfb, stream)
  if (!file) {
    const document = CFB.find(cfb, 'CONTENTS') ?? CFB.find(cfb, 'Package')
    if (document) return new Uint8Array(document.content)
  }
  if (!file) throw new DocumentError('UNSUPPORTED_EMBEDDING')
  const b = Buffer.from(file.content)
  let i = 6
  for (let n = 0; n < 2; n++) {
    i = b.indexOf(0, i) + 1
    if (!i) throw new DocumentError('INVALID_EMBEDDING')
  }
  i += 4
  i += 4 + b.readUInt32LE(i)
  const count = b.readUInt32LE(i)
  if (count > b.length - i - 4) throw new DocumentError('INVALID_EMBEDDING')
  return new Uint8Array(b.subarray(i + 4, i + 4 + count))
}
export function objects(doc: WordPackage) {
  return Array.from(doc.body.getElementsByTagNameNS(O, 'OLEObject')).filter(
    (e) => e.getAttribute('Type') === 'Embed'
  )
}
export function resolve(doc: WordPackage, node: Element) {
  doc.require(node)
  const id = node.getAttributeNS(R, 'id')
  const link = children(doc.root(relPath(main))).find((e) => e.getAttribute('Id') === id)
  const target = link?.getAttribute('Target')
  const path =
    target && posix.normalize(target.startsWith('/') ? target.slice(1) : 'word/' + target)
  if (
    !link ||
    link.getAttribute('TargetMode') === 'External' ||
    !path ||
    !path.startsWith('word/embeddings/') ||
    !doc.entries[path]
  )
    throw new DocumentError('MISSING_ATTACHMENT')
  const name =
    ancestor(node, 'object')?.getElementsByTagNameNS(V, 'shape')[0]?.getAttribute('title') ||
    posix.basename(path)
  return { id, link, path, name }
}
export function read(doc: WordPackage, node: Element) {
  const { path } = resolve(doc, node)
  return path.endsWith('.bin') ? unpack(doc.entries[path]) : new Uint8Array(doc.entries[path])
}
function payload(name: string, data: Uint8Array) {
  if (
    !name ||
    /[/\\]/.test(name) ||
    Array.from(name).some((c) => c.charCodeAt(0) < 32) ||
    !(data instanceof Uint8Array) ||
    !data.length
  )
    throw new DocumentError('INVALID_ATTACHMENT')
  const ext = posix.extname(name).slice(1).toLowerCase(),
    format = formats.get(ext)
  if (format)
    return {
      ext,
      prog: format[0],
      type: 'application/vnd.openxmlformats-officedocument.' + format[1],
      bytes: new Uint8Array(data)
    }
  return {
    ext: 'bin',
    prog: 'Package',
    type: 'application/vnd.openxmlformats-officedocument.oleObject',
    bytes: pack(name, data)
  }
}
export async function insert(doc: WordPackage, p: Element, name: string, data: Uint8Array) {
  const { ext, prog, type, bytes } = payload(name, data)
  const { createCanvas, GlobalFonts } = await import('@napi-rs/canvas')
  if (!GlobalFonts.has('NcuratorSceneSans')) {
    const font = await readFile(join(runtimeDirectory, 'scene-sans.otf'))
    if (!GlobalFonts.register(font, 'NcuratorSceneSans'))
      throw new DocumentError('FONT_UNAVAILABLE')
  }
  const icon = createCanvas(384, 120),
    ctx = icon.getContext('2d')
  ctx.fillStyle = '#e8f0fa'
  ctx.fillRect(0, 0, 384, 120)
  ctx.fillStyle = '#154477'
  ctx.font = '30px NcuratorSceneSans, sans-serif'
  ctx.fillText(name, 14, 72, 356)
  doc.require(p)
  const iconId = register(doc, icon.toBuffer('image/png'))
  let i = 1
  while (
    doc.has('word/embeddings/object' + i + '.' + ext) ||
    objects(doc).some((e) => e.getAttribute('ShapeID') === '_x0000_i' + (1024 + i))
  )
    i++
  const path = 'word/embeddings/object' + i + '.' + ext
  const id = doc.register(path, type, R + (ext === 'bin' ? '/oleObject' : '/package'))
  doc.entries[path] = bytes
  const obj = add(add(p, 'r'), 'object')
  const shape = obj.appendChild(obj.ownerDocument!.createElementNS(V, 'v:shape'))
  shape.setAttribute('id', '_x0000_i' + (1024 + i))
  shape.setAttribute('type', '#_x0000_t75')
  shape.setAttribute('title', name)
  shape.setAttribute('style', 'width:96pt;height:30pt')
  const image = shape.appendChild(obj.ownerDocument!.createElementNS(V, 'v:imagedata'))
  image.setAttributeNS(R, 'r:id', iconId)
  image.setAttributeNS(O, 'o:title', name)
  const ole = obj.appendChild(obj.ownerDocument!.createElementNS(O, 'o:OLEObject'))
  for (const [k, v] of Object.entries({
    Type: 'Embed',
    ProgID: prog,
    ShapeID: shape.getAttribute('id')!,
    DrawAspect: 'Icon',
    ObjectID: '_' + (1000000000 + i)
  }))
    ole.setAttribute(k, v)
  ole.setAttributeNS(R, 'r:id', id)
  return ole
}
export function change(doc: WordPackage, node: Element, data?: Uint8Array) {
  const { name, path, id, link } = resolve(doc, node)
  if (
    objects(doc).filter((e) => e.getAttributeNS(R, 'id') === id).length > 1 ||
    children(doc.root(relPath(main))).some(
      (e) => e !== link && e.getAttribute('Target') === link.getAttribute('Target')
    )
  )
    throw new DocumentError('SHARED_ATTACHMENT')
  doc.editNode(node)
  if (data) {
    const next = payload(name, data)
    if (!path.endsWith('.' + next.ext) || node.getAttribute('ProgID') !== next.prog)
      throw new DocumentError('UNSUPPORTED_EMBEDDING')
    doc.entries[path] = next.bytes
  } else {
    const object = ancestor(node, 'object')
    const iconId = object?.getElementsByTagNameNS(V, 'imagedata')[0]?.getAttributeNS(R, 'id')
    remove(object ?? node)
    if (
      iconId &&
      !Array.from(doc.body.getElementsByTagName('*')).some((e) =>
        ['id', 'embed', 'link'].some((key) => e.getAttributeNS(R, key) === iconId)
      )
    ) {
      const icon = children(doc.root(relPath(main))).find((e) => e.getAttribute('Id') === iconId)
      if (icon?.getAttribute('Type') === R + '/image') {
        remove(icon)
        const target = icon.getAttribute('Target')
        if (target && icon.getAttribute('TargetMode') !== 'External')
          doc.removeUnusedMedia(posix.resolve('/word', target).slice(1))
      }
    }
    doc.edit(relPath(main))
    remove(link)
    delete doc.entries[path]
    doc.edit('[Content_Types].xml')
    remove(
      children(doc.root('[Content_Types].xml')).find(
        (e) => e.getAttribute('PartName') === '/' + path
      )
    )
  }
}
