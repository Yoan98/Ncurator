import { posix } from 'node:path'
import { writeFile } from 'node:fs/promises'
import { DocumentError, previewPath } from '../runtime/file'
import { type WordPackage, R, W, add, ancestor, children, relPath, main, parse } from './package'
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing'
const PIC = 'http://schemas.openxmlformats.org/drawingml/2006/picture'
const VML = 'urn:schemas-microsoft-com:vml'
export function images(root: Element) {
  return [
    ...Array.from(root.getElementsByTagNameNS(A, 'blip')),
    ...Array.from(root.getElementsByTagNameNS(VML, 'imagedata'))
  ].filter((n) => n.getAttributeNS(R, attribute(n)) && !ancestor(n, 'object'))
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
export function register(doc: WordPackage, bytes: Uint8Array) {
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

function drawing(doc: WordPackage, node: Element) {
  doc.require(node)
  let parent = node.parentNode as Element | null
  while (parent && parent.localName !== 'drawing') parent = parent.parentNode as Element | null
  if (!parent || parent.getElementsByTagNameNS(A, 'blip').length !== 1)
    throw new DocumentError('UNSUPPORTED_IMAGE')
  doc.editNode(parent)
  return parent
}
export function resize(doc: WordPackage, node: Element, width: number, height: number) {
  if (![width, height].every((n) => Number.isFinite(n) && n > 0 && n <= 1584))
    throw new DocumentError('INVALID_SIZE')
  const parent = drawing(doc, node)
  for (const el of [
    ...Array.from(parent.getElementsByTagNameNS(WP, 'extent')),
    ...Array.from(parent.getElementsByTagNameNS(A, 'ext')).filter((e) => e.hasAttribute('cx'))
  ]) {
    el.setAttribute('cx', String(Math.round(width * 12700)))
    el.setAttribute('cy', String(Math.round(height * 12700)))
  }
}
export function erase(doc: WordPackage, node: Element) {
  const parent = drawing(doc, node)
  parent.parentNode!.removeChild(parent)
}

export function crop(
  doc: WordPackage,
  node: Element,
  options: { left?: number; right?: number; top?: number; bottom?: number }
) {
  const { left = 0, right = 0, top = 0, bottom = 0 } = options
  if (
    ![left, right, top, bottom].every((n) => Number.isFinite(n) && n >= 0 && n < 1) ||
    left + right >= 1 ||
    top + bottom >= 1
  )
    throw new DocumentError('INVALID_CROP')
  drawing(doc, node)
  const fill = node.parentNode as Element
  const rect =
    fill.getElementsByTagNameNS(A, 'srcRect')[0] ??
    fill.insertBefore(fill.ownerDocument!.createElementNS(A, 'a:srcRect'), node.nextSibling)
  for (const [side, n] of Object.entries({ l: left, r: right, t: top, b: bottom }))
    rect.setAttribute(side, String(Math.round(n * 100000)))
}
export function wrap(
  doc: WordPackage,
  node: Element,
  type: 'inline' | 'square' | 'topAndBottom' | 'behind' | 'front',
  x: number,
  y: number
) {
  if (
    !['inline', 'square', 'topAndBottom', 'behind', 'front'].includes(type) ||
    ![x, y].every(Number.isFinite)
  )
    throw new DocumentError('INVALID_WRAP')
  const parent = drawing(doc, node)
  const source =
    parent.getElementsByTagNameNS(WP, 'inline')[0] ?? parent.getElementsByTagNameNS(WP, 'anchor')[0]
  if (!source) throw new DocumentError('UNSUPPORTED_IMAGE')
  const floating = type !== 'inline'
  const make = (name: string, fields: Record<string, string> = {}) => {
    const el = node.ownerDocument!.createElementNS(WP, 'wp:' + name)
    for (const [key, v] of Object.entries(fields)) el.setAttribute(key, v)
    return el
  }
  const frame = floating
    ? make('anchor', {
        simplePos: '0',
        relativeHeight: '251658240',
        behindDoc: type === 'behind' ? '1' : '0',
        locked: '0',
        layoutInCell: '1',
        allowOverlap: '1',
        distT: '0',
        distB: '0',
        distL: '114300',
        distR: '114300'
      })
    : make('inline')
  if (floating) {
    frame.appendChild(make('simplePos', { x: '0', y: '0' }))
    for (const [axis, relativeFrom, offset] of [
      ['H', 'column', x],
      ['V', 'paragraph', y]
    ] as const) {
      const position = frame.appendChild(make('position' + axis, { relativeFrom }))
      position.appendChild(make('posOffset')).textContent = String(Math.round(offset * 12700))
    }
  }
  for (const child of children(source)) {
    if (
      child.namespaceURI === WP &&
      !['extent', 'effectExtent', 'docPr', 'cNvGraphicFramePr'].includes(child.localName)
    )
      continue
    if (floating && child.localName === 'docPr')
      frame.appendChild(
        type === 'square'
          ? make('wrapSquare', { wrapText: 'bothSides' })
          : make(type === 'topAndBottom' ? 'wrapTopAndBottom' : 'wrapNone')
      )
    frame.appendChild(child)
  }
  parent.replaceChild(frame, source)
}
