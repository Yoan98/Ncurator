import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import { resolveDocxRelationshipTarget } from './relationshipPath'

type DocxValidationProblem = { code: string; message: string }

const REQUIRED_ENTRIES = ['[Content_Types].xml', '_rels/.rels', 'word/document.xml']

const hasZipEntry = (zip: JSZip, name: string): boolean => {
  return Boolean(zip.file(name))
}

const parseXml = (text: string): Document => {
  return new DOMParser().parseFromString(text, 'application/xml')
}

const sourcePartForRelationships = (relationshipsPart: string): string | undefined => {
  if (relationshipsPart === '_rels/.rels') return ''
  const marker = '/_rels/'
  const markerIndex = relationshipsPart.lastIndexOf(marker)
  if (markerIndex < 0 || !relationshipsPart.endsWith('.rels')) return undefined
  const parent = relationshipsPart.slice(0, markerIndex)
  const filename = relationshipsPart.slice(markerIndex + marker.length, -'.rels'.length)
  return parent ? `${parent}/${filename}` : filename
}

const findRelationshipsProblems = async (zip: JSZip): Promise<DocxValidationProblem[]> => {
  const problems: DocxValidationProblem[] = []
  const relationshipParts = Object.keys(zip.files).filter((entry) => entry.endsWith('.rels'))
  for (const relationshipsPart of relationshipParts) {
    const sourcePart = sourcePartForRelationships(relationshipsPart)
    if (sourcePart === undefined) continue
    const relsFile = zip.file(relationshipsPart)
    if (!relsFile) continue
    const relsText = await relsFile.async('text')
    if (!relsText) continue
    const relsDoc = parseXml(relsText)
    const nodes = relsDoc.getElementsByTagName('Relationship')
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes.item(i)
      if (!node) continue
      const targetMode = node.getAttribute('TargetMode') || ''
      if (targetMode.toLowerCase() === 'external') continue
      const target = node.getAttribute('Target') || ''
      const normalized = resolveDocxRelationshipTarget(target, sourcePart)
      if (!normalized) {
        problems.push({
          code: 'rels_target_missing',
          message: `缺少引用目标：${target || '（空）'}`
        })
        continue
      }
      if (!hasZipEntry(zip, normalized)) {
        problems.push({
          code: 'rels_target_missing',
          message: `缺少引用目标：${normalized}`
        })
      }
    }
  }
  return problems
}

export const validateDocxBuffer = async (buffer: Buffer): Promise<DocxValidationProblem[]> => {
  const problems: DocxValidationProblem[] = []
  const zip = await JSZip.loadAsync(buffer)

  for (const entry of REQUIRED_ENTRIES) {
    if (!hasZipEntry(zip, entry)) {
      problems.push({
        code: 'missing_entry',
        message: `缺少必需的条目：${entry}`
      })
    }
  }

  const docXmlFile = zip.file('word/document.xml')
  if (!docXmlFile) {
    return problems
  }

  const docXmlText = await docXmlFile.async('text')
  if (!docXmlText) {
    problems.push({
      code: 'empty_document_xml',
      message: 'word/document.xml 为空'
    })
    return problems
  }

  const docDom = parseXml(docXmlText)
  const documentNode = docDom.getElementsByTagNameNS(
    'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
    'document'
  )
  if (documentNode.length === 0) {
    problems.push({
      code: 'invalid_document_xml',
      message: 'word/document.xml 缺少 w:document 根节点'
    })
  }

  const relProblems = await findRelationshipsProblems(zip)
  problems.push(...relProblems)
  return problems
}

const problemKey = (problem: DocxValidationProblem): string =>
  `${problem.code}\u0000${problem.message}`

export const findNewDocxValidationProblems = (
  baseline: readonly DocxValidationProblem[],
  current: readonly DocxValidationProblem[]
): DocxValidationProblem[] => {
  const known = new Set(baseline.map(problemKey))
  return current.filter((problem) => !known.has(problemKey(problem)))
}
