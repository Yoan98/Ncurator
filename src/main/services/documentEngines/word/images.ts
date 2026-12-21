import { posix } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { DocumentError, previewPath } from '../runtime/file'
import { type WordPackage, R, W, add, children, relPath, main, parse } from './package'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const VML = 'urn:schemas-microsoft-com:vml'
export function images(root: Element) {
  return [
    ...Array.from(root.getElementsByTagNameNS(A, 'blip')),
    ...Array.from(root.getElementsByTagNameNS(VML, 'imagedata'))
  ].filter((n) => n.getAttributeNS(R, attribute(n)))
}
const attribute = (node: Element) => (node.namespaceURI === VML ? 'id' : 'embed')
export function media(doc: WordPackage, node: Element) {
  doc.require(node)
  const path = relPath(main)
  if (!doc.has(path)) return
  const id = node.getAttributeNS(R, attribute(node))
  const link = children(doc.root(path)).find(
    (x) => x.getAttribute('Id') === id && x.getAttribute('Type')?.endsWith('/image')
  )
  if (!link || link.getAttribute('TargetMode') === 'External') return
  const target = link.getAttribute('Target')
  if (!target) return
  const name = posix.resolve('/word', target).slice(1)
  return doc.entries[name] ? { name, bytes: doc.entries[name] } : undefined
}

export function description(node: Element) {
  let current: Node | null = node
  while (current && current.nodeType === 1) {
    const el = current as Element
    if (el.namespaceURI === W && el.localName === 'drawing') {
      const p = el.getElementsByTagNameNS(WP, 'docPr')[0]
      return p?.getAttribute('descr') || p?.getAttribute('name') || ''
    }
    current = el.parentNode
  }
  return ''
}
export async function renderImage(bytes: Uint8Array) {
  const { createCanvas, loadImage } = await import('@napi-rs/canvas')
  const image = await loadImage(Buffer.from(bytes))
  const ratio = Math.min(1, 3000 / Math.max(image.width, image.height))
  const width = Math.max(1, Math.round(image.width * ratio)),
    height = Math.max(1, Math.round(image.height * ratio))
  const canvas = createCanvas(width, height)
  canvas.getContext('2d').drawImage(image, 0, 0, width, height)
  const path = await previewPath()
  await writeFile(path, canvas.toBuffer('image/png'), { flag: 'wx' })
  return { path, width, height }
}
function register(doc: WordPackage, bytes: Uint8Array) {
  const format =
    bytes[0] === 0x89 && bytes[1] === 80 && bytes[2] === 78 && bytes[3] === 71
      ? 'png'
      : bytes[0] === 255 && bytes[1] === 216
        ? 'jpeg'
        : null
  if (!format) throw new DocumentError('UNSUPPORTED_IMAGE')
  let i = 1
  while (doc.has('word/media/image' + i + '.' + format)) i++
  const part = 'word/media/image' + i + '.' + format
  const id = doc.register(part, 'image/' + format, R + '/image')
  doc.entries[part] = new Uint8Array(bytes)
  return id
}
export function replaceImage(doc: WordPackage, node: Element, bytes: Uint8Array) {
  doc.require(node)
  if (node.getElementsByTagNameNS('*', 'svgBlip').length)
    throw new DocumentError('UNSUPPORTED_IMAGE')
  const id = register(doc, bytes)
  doc.editNode(node)
  node.setAttributeNS(R, 'r:' + attribute(node), id)
}
export function appendImage(
  doc: WordPackage,
  p: Element,
  bytes: Uint8Array,
  options: { width: number; height: number; alt?: string }
) {
  const [cx, cy] = [options.width, options.height].map((n) => {
    if (!Number.isFinite(n) || n <= 0 || n > 169056) return invalidBounds()
    return Math.round(n * 12700)
  })
  const ids = new Set(
    Array.from(doc.body.getElementsByTagNameNS(WP, 'docPr'), (n) => n.getAttribute('id'))
  )
  let id = 1
  while (ids.has(String(id))) id++
  const rid = register(doc, bytes)
  const template =
    '<w:drawing xmlns:w="' +
    W +
    '" xmlns:a="' +
    A +
    '" xmlns:wp="' +
    WP +
    '" xmlns:pic="' +
    PIC +
    '" xmlns:r="' +
    R +
    '">' +
    '<wp:inline><wp:extent cx="' +
    cx +
    '" cy="' +
    cy +
    '"/><wp:docPr id="' +
    id +
    '" name="Image ' +
    id +
    '"/>' +
    '<a:graphic><a:graphicData uri="' +
    PIC +
    '"><pic:pic><pic:nvPicPr><pic:cNvPr id="0" name="Image"/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="' +
    rid +
    '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="' +
    cx +
    '" cy="' +
    cy +
    '"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr>' +
    '</pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>'
  const drawing = p.ownerDocument!.importNode(parse(template).documentElement, true)
  if (options.alt) drawing.getElementsByTagNameNS(WP, 'docPr')[0].setAttribute('descr', options.alt)
  doc.editNode(p)
  add(p, 'r').appendChild(drawing)
  return drawing.getElementsByTagNameNS(A, 'blip')[0]
}
function invalidBounds(): never {
  throw new DocumentError('INVALID_BOUNDS')
}
