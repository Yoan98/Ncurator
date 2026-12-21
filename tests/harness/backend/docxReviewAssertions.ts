import type { ParsedDocxBundle } from '../../../src/main/services/documentEngines/word/adapters/ooxml/bundle'
import {
  getAttr,
  isElementNode
} from '../../../src/main/services/documentEngines/word/adapters/ooxml/dom'
import {
  effectivePropertyElements,
  enabled,
  fontScript,
  type DocxStyleContext
} from '../../../src/main/services/documentEngines/word/adapters/ooxml/styleResolver'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
const REVIEW = 'urn:ncurator:docx-review'
export const readReviewPart = async (
  buffer: Buffer,
  name = 'word/document.xml'
): Promise<Document> => {
  const zip = await JSZip.loadAsync(buffer)
  const entry = zip.file(name)
  if (!entry) throw new Error(`missing review part ${name}`)
  return new DOMParser().parseFromString(await entry.async('text'), 'application/xml')
}
export const elementChildren = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((n) => n.nodeType === 1) as Element[]
const reviewKind = (element: Element): string =>
  element.getAttributeNS(REVIEW, 'change') || ''
const visibleText = (element: Element): string => {
  if (['t', 'delText'].includes(element.localName)) return element.textContent || ''
  if (element.localName === 'tab') return '\t'
  if (['br', 'cr'].includes(element.localName)) return '\n'
  return elementChildren(element).map(visibleText).join('')
}
export const projectReview = (element: Element, accept: boolean): Element | null => {
  if (reviewKind(element) === (accept ? 'deleted' : 'inserted')) return null
  const copy = element.cloneNode(false) as Element
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === 1) {
      const projected = projectReview(child as Element, accept)
      if (projected) copy.appendChild(projected)
    } else copy.appendChild(child.cloneNode(true))
  }
  return copy
}
export const storyText = (document: Document, accept?: boolean): string[] => {
  const body = document.getElementsByTagNameNS(W, 'body')[0] || document.documentElement
  return elementChildren(body)
    .filter((e) => e.localName !== 'sectPr')
    .flatMap((e) => {
      const projected = accept === undefined ? e : projectReview(e, accept)
      return projected ? [visibleText(projected)] : []
    })
}
export const reviewRuns = (
  document: Document
): Array<{ text: string; kind: string; xml: string }> =>
  Array.from(document.getElementsByTagNameNS(W, 'r')).map((run) => ({
    text: visibleText(run),
    kind: reviewKind(run),
    xml: run.toString()
  }))

/** A small OOXML package for algorithm tests; all integration tests use the public tools. */
export const reviewBuffer = async (
  body: string,
  extras: Record<string, string | Buffer> = {}
): Promise<Buffer> => {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>'
  )
  zip.file(
    '_rels/.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="root" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>'
  )
  zip.file(
    'word/document.xml',
    `<w:document xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`
  )
  zip.file(
    'word/_rels/document.xml.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"/>'
  )
  for (const [name, value] of Object.entries(extras)) zip.file(name, value)
  return await zip.generateAsync({ type: 'nodebuffer' })
}
export const paragraphXml = (text: string, rPr = '', pPr = ''): string =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r>${rPr ? `<w:rPr>${rPr}</w:rPr>` : ''}<w:t xml:space="preserve">${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</w:t></w:r></w:p>`

// Read each story once. AlternateContent contains two representations of the same text.
export function wordBlocks(bundle: ParsedDocxBundle, paragraphsOnly = false) {
  function content(node: Element): string {
    if (['del', 'moveFrom', 'instrText'].includes(node.localName)) return ''
    if (node.localName === 't' && node.namespaceURI === W) return node.textContent ?? ''
    const children = elementChildren(node)
    if (node.localName === 'AlternateContent') {
      const choice =
        children.find((n) => n.localName === 'Choice') ??
        children.find((n) => n.localName === 'Fallback')
      return choice ? content(choice) : ''
    }
    return children.map(content).join('')
  }
  function blocks(node: Element): string[] {
    if (node.localName === 'p') return [content(node)]
    if (node.localName === 'tbl' || node.localName === 'sdt')
      return paragraphsOnly ? [] : [content(node)]
    if (['del', 'moveFrom', 'drawing', 'pict', 'object'].includes(node.localName)) return []
    return elementChildren(node).flatMap(blocks)
  }
  return bundle.stories.flatMap(({ root }) => blocks(root))
}

const numberAttr = (node: Element | null | undefined, name: string): number | undefined => {
  if (!node) return undefined
  const raw = getAttr(node, name).trim()
  if (!raw) return undefined
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : undefined
}

const halfPointsToPt = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : value / 2

const compact = <T extends object>(value: T): T | undefined => {
  const entries = Object.entries(value).filter(([, entry]) => entry !== undefined)
  return entries.length > 0 ? (Object.fromEntries(entries) as T) : undefined
}

const hexColor = (value: string): string | undefined =>
  /^[0-9a-f]{6}$/i.test(value) ? value.toUpperCase() : undefined

export const readRunStyle = (run: Element, context: DocxStyleContext) => {
  let paragraph = run.parentNode
  while (paragraph && (!isElementNode(paragraph) || paragraph.localName !== 'p')) {
    paragraph = paragraph.parentNode
  }
  const properties = effectivePropertyElements(
    context,
    isElementNode(paragraph) ? paragraph : run,
    run
  )
  const bool = (name: string): boolean | undefined => {
    const property = properties.get(name)
    return property ? enabled(property) : undefined
  }
  const color = properties.get('color')
  const highlight = properties.get('shd')
  const fonts = properties.get('rFonts')
  const size = properties.get('sz')
  const underline = properties.get('u')
  const script = fontScript(run.textContent || '')
  return compact({
    bold: bool('b'),
    italic: bool('i'),
    underline: underline ? getAttr(underline, 'val') !== 'none' && enabled(underline) : undefined,
    strike: bool('strike'),
    color: color ? hexColor(getAttr(color, 'val')) : undefined,
    highlight: highlight ? hexColor(getAttr(highlight, 'fill')) : undefined,
    fontFamily: fonts
      ? getAttr(fonts, script) || getAttr(fonts, 'ascii') || getAttr(fonts, 'eastAsia') || undefined
      : undefined,
    fontSize: halfPointsToPt(numberAttr(size, 'val'))
  })
}
