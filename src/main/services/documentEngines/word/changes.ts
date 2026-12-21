import { all, attr, children, first, main, parentOf, xml, type WordPackage } from './package'
import { alignOrder, diffTokens, graphemes } from './sequenceDiff'
import { content, paragraphNodes } from './text'

// Keep positions only. Formatting and resources are read lazily from the
// opening package, so ordinary scripts never have to parse a second document.
export const openingPositions = (nodes: readonly Element[]) =>
  new WeakMap(nodes.map((node, i) => [node, i]))

const properties = (node?: Element) => (node && children(node).length ? xml(node) : '')

function paragraph(node?: Element) {
  const spans: { text: string; format: string }[] = []
  const style = node ? properties(first(node, 'pPr')) : ''
  const { text, pieces } = node ? content(node) : { text: '', pieces: [] }
  for (const piece of pieces) {
    if (!piece.text) continue
    const format = properties(first(parentOf(piece.node) ?? undefined, 'rPr'))
    const last = spans.at(-1)
    if (last?.format === format) last.text += piece.text
    else spans.push({ text: piece.text, format })
  }
  return { text, style, spans }
}

type Paragraph = ReturnType<typeof paragraph>
const tokens = (p: Paragraph) =>
  p.spans.flatMap(({ text, format }) => graphemes(text).map((key) => ({ key, format })))

function differentFormat(a: Paragraph, b: Paragraph) {
  if (a.style !== b.style) return true
  if (!a.spans.length || !b.spans.length) return [...a.spans, ...b.spans].some((s) => !!s.format)
  if (a.spans.length !== b.spans.length || a.spans.some((s, i) => s.format !== b.spans[i].format))
    return true
  if (a.spans.length === 1 || a.spans.every((s, i) => s.text === b.spans[i].text)) return false
  // Text may grow inside one styled run. Compare the formatting of characters
  // that survived the edit, not absolute offsets or the number of XML runs.
  const oldTokens = tokens(a),
    newTokens = tokens(b)
  let i = 0,
    j = 0
  for (const chunk of diffTokens(oldTokens, newTokens)) {
    if (chunk.added) j += chunk.count
    else if (chunk.removed) i += chunk.count
    else
      for (let k = 0; k < chunk.count; k++)
        if (oldTokens[i++].format !== newTokens[j++].format) return true
  }
  return false
}

function tableStructure(body: Element) {
  const value = (node: Element, key: string) => {
    const prop = first(node, key)
    return prop ? attr(prop, 'val') || 'continue' : null
  }
  return JSON.stringify(
    all(body, 'tbl').map((table) => [
      first(table, 'tblGrid')?.getElementsByTagNameNS(table.namespaceURI, 'gridCol').length,
      children(table, 'tr').map((row) => {
        const props = first(row, 'trPr')
        return [
          props && value(props, 'gridBefore'),
          props && value(props, 'gridAfter'),
          children(row, 'tc').map((cell) => {
            const pr = first(cell, 'tcPr')
            return ['gridSpan', 'vMerge', 'hMerge'].map((key) => (pr ? value(pr, key) : null))
          })
        ]
      })
    ])
  )
}

export function compareWordChanges(doc: WordPackage, positions: WeakMap<Element, number>) {
  const original = doc.openingVersion()
  const before = paragraphNodes(original.body)
  const after = paragraphNodes(doc.body)
  const matches = new Map<number, number>()
  after.forEach((node, j) => {
    const i = positions.get(node)
    if (i !== undefined) matches.set(i, j)
  })
  const { moved } = alignOrder(before.length, after.length, matches)
  const paragraphs: {
    before: number | null
    after: number | null
    textChanged: boolean
    directFormatChanged: boolean
  }[] = []
  const compare = (i?: number, j?: number) => {
    const a = paragraph(i === undefined ? undefined : before[i])
    const b = paragraph(j === undefined ? undefined : after[j])
    const textChanged = a.text !== b.text
    const directFormatChanged = differentFormat(a, b)
    if (i === undefined || j === undefined || moved.has(i) || textChanged || directFormatChanged)
      paragraphs.push({
        before: i === undefined ? null : i + 1,
        after: j === undefined ? null : j + 1,
        textChanged,
        directFormatChanged
      })
  }
  before.forEach((_, i) => compare(i, matches.get(i)))
  after.forEach((node, j) => {
    if (!positions.has(node)) compare(undefined, j)
  })
  const previous = original.entries
  const current = doc.parts()
  const parts = new Set([...Object.keys(previous), ...Object.keys(current)])
  parts.delete(main)
  const changedParts = [...parts]
    .filter(
      (name) =>
        !previous[name] || !current[name] || Buffer.compare(previous[name], current[name]) !== 0
    )
    .sort()
  return {
    paragraphs,
    tableStructureChanged: tableStructure(original.body) !== tableStructure(doc.body),
    changedParts
  }
}
