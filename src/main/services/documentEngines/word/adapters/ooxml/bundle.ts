import JSZip from 'jszip'
import path from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import { getAttr } from './dom'
import { resolveDocxRelationshipTarget } from './relationshipPath'

const WORD_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'

export type DocxStoryPart = {
  story: {
    storyId: string
    type: 'body' | 'header' | 'footer' | 'footnote' | 'endnote' | 'textbox'
  }
  partName: string
  dom: Document
  root: Element
  relationshipTargets: Map<string, string>
  relationshipTypes: Map<string, string>
  relationshipTargetModes: Map<string, string>
}

export type ParsedDocxBundle = {
  zip: JSZip
  documentDom: Document
  stylesDom?: Document
  stories: DocxStoryPart[]
}

const parseXml = (text: string): Document => {
  return new DOMParser().parseFromString(text, 'application/xml')
}

const readZipText = async (zip: JSZip, entry: string): Promise<string> => {
  const file = zip.file(entry)
  if (!file) return ''
  return await file.async('text')
}

const relationshipPartName = (partName: string): string => {
  const directory = path.posix.dirname(partName)
  const fileName = path.posix.basename(partName)
  return path.posix.join(directory, '_rels', `${fileName}.rels`)
}

const parsePartRelationships = async (
  zip: JSZip,
  partName: string
): Promise<{
  targets: Map<string, string>
  types: Map<string, string>
  targetModes: Map<string, string>
}> => {
  const targets = new Map<string, string>()
  const types = new Map<string, string>()
  const targetModes = new Map<string, string>()
  const xml = await readZipText(zip, relationshipPartName(partName))
  if (!xml) return { targets, types, targetModes }
  const dom = parseXml(xml)
  const relationships = dom.getElementsByTagName('Relationship')
  for (let index = 0; index < relationships.length; index += 1) {
    const relationship = relationships.item(index)
    if (!relationship) continue
    const id = relationship.getAttribute('Id') || ''
    if (!id) continue
    const target = relationship.getAttribute('Target') || ''
    const mode = relationship.getAttribute('TargetMode') || ''
    targets.set(id, target)
    types.set(id, relationship.getAttribute('Type') || '')
    targetModes.set(id, mode)
  }
  return { targets, types, targetModes }
}

const getBody = (doc: Document): Element => {
  const bodies = doc.getElementsByTagNameNS(WORD_NS, 'body')
  const body = bodies.item(0)
  if (!body) throw new Error('word/document.xml 缺少 w:body')
  return body
}

export const loadDocxBundle = async (buffer: Buffer): Promise<ParsedDocxBundle> => {
  const zip = await JSZip.loadAsync(buffer)
  const documentXml = await readZipText(zip, 'word/document.xml')
  if (!documentXml) {
    throw new Error('DOCX 缺少 word/document.xml')
  }
  const documentDom = parseXml(documentXml)
  const stylesXml = await readZipText(zip, 'word/styles.xml')
  const stylesDom = stylesXml ? parseXml(stylesXml) : undefined
  const documentRelationships = await parsePartRelationships(zip, 'word/document.xml')
  const relationshipTargets = documentRelationships.targets
  const relationshipTypes = documentRelationships.types
  const relationshipTargetModes = documentRelationships.targetModes
  const stories: DocxStoryPart[] = [
    {
      story: { storyId: 'body', type: 'body' },
      partName: 'word/document.xml',
      dom: documentDom,
      root: getBody(documentDom),
      relationshipTargets,
      relationshipTypes,
      relationshipTargetModes
    }
  ]
  const storyPartTypes = [
    ['header', 'header'],
    ['footer', 'footer'],
    ['footnotes', 'footnote'],
    ['endnotes', 'endnote']
  ] as const
  const loadedPartDoms = new Map<string, Document>([['word/document.xml', documentDom]])
  for (const [relationshipId, relationshipType] of relationshipTypes) {
    const match = storyPartTypes.find(([suffix]) => relationshipType.endsWith(`/${suffix}`))
    if (!match) continue
    const target = relationshipTargets.get(relationshipId) || ''
    const partName = resolveDocxRelationshipTarget(target, 'word/document.xml')
    if (!partName || loadedPartDoms.has(partName)) continue
    const xml = await readZipText(zip, partName)
    if (!xml) continue
    const dom = parseXml(xml)
    loadedPartDoms.set(partName, dom)
    const relationships = await parsePartRelationships(zip, partName)
    const [, type] = match
    if (type === 'footnote' || type === 'endnote') {
      const roots = Array.from(dom.getElementsByTagNameNS(WORD_NS, type)).filter((root) => {
        const nativeId = Number(getAttr(root, 'id'))
        return !Number.isFinite(nativeId) || nativeId > 0
      })
      roots.forEach((root, index) => {
        const nativeId = getAttr(root, 'id') || String(index)
        stories.push({
          story: { storyId: `${type}:${partName}#${nativeId}`, type },
          partName,
          dom,
          root,
          relationshipTargets: relationships.targets,
          relationshipTypes: relationships.types,
          relationshipTargetModes: relationships.targetModes
        })
      })
    } else {
      const root = dom.documentElement
      if (!root) continue
      stories.push({
        story: { storyId: `${type}:${partName}`, type },
        partName,
        dom,
        root,
        relationshipTargets: relationships.targets,
        relationshipTypes: relationships.types,
        relationshipTargetModes: relationships.targetModes
      })
    }
  }
  for (const [partName, dom] of loadedPartDoms) {
    const relationships =
      partName === 'word/document.xml'
        ? documentRelationships
        : await parsePartRelationships(zip, partName)
    const textboxes = Array.from(dom.getElementsByTagNameNS(WORD_NS, 'txbxContent'))
    textboxes.forEach((root, index) => {
      stories.push({
        story: { storyId: `textbox:${partName}#${String(index)}`, type: 'textbox' },
        partName,
        dom,
        root,
        relationshipTargets: relationships.targets,
        relationshipTypes: relationships.types,
        relationshipTargetModes: relationships.targetModes
      })
    })
  }
  return { zip, documentDom, stylesDom, stories }
}
