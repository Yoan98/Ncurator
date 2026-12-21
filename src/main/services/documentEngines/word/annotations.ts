import { randomBytes } from 'node:crypto'
import { DocumentError } from '../runtime/file'
import {
  W,
  W14,
  W15,
  R,
  add,
  all,
  first,
  children,
  attr,
  remove,
  appendText,
  wordType,
  ancestor,
  parentOf,
  type WordPackage
} from './package'
import { content, isolate } from './text'
import type { RevisionInfo, CommentInfo } from './index'

const commentsPart = 'word/comments.xml'
const threadsPart = 'word/commentsExtended.xml'
function commentsRoot(doc: WordPackage) {
  if (!doc.has(commentsPart)) doc.register(commentsPart, wordType('comments'), R + '/comments')
  return doc.root(commentsPart, '<w:comments xmlns:w="' + W + '"/>')
}
function lastParagraph(comment: Element) {
  const p = all(comment, 'p').at(-1)
  if (!p) throw new DocumentError('INVALID_COMMENT')
  return p
}
function paragraphId(comment: Element) {
  const p = lastParagraph(comment)
  let id = p.getAttributeNS(W14, 'paraId')
  if (!id) {
    id = randomBytes(4).toString('hex').toUpperCase()
    p.setAttributeNS(W14, 'w14:paraId', id)
  }
  return id
}
function thread(doc: WordPackage, comment: Element, parentId?: string) {
  if (!doc.has(threadsPart))
    doc.register(
      threadsPart,
      'application/vnd.ms-word.commentsExtended+xml',
      'http://schemas.microsoft.com/office/2011/relationships/commentsExtended'
    )
  const root = doc.root(threadsPart, '<w15:commentsEx xmlns:w15="' + W15 + '"/>')
  const paraId = paragraphId(comment)
  let el = children(root).find((c) => c.getAttributeNS(W15, 'paraId') === paraId)
  if (!el) {
    el = root.ownerDocument!.createElementNS(W15, 'w15:commentEx')
    el.setAttributeNS(W15, 'w15:paraId', paraId)
    el.setAttributeNS(W15, 'w15:done', '0')
    root.appendChild(el)
  }
  if (parentId) el.setAttributeNS(W15, 'w15:paraIdParent', parentId)
  doc.edit(threadsPart)
  doc.edit(commentsPart)
  return el
}
export function listComments(doc: WordPackage): readonly CommentInfo[] {
  if (!doc.has(commentsPart)) return Object.freeze([])
  const nodes = children(commentsRoot(doc), 'comment')
  const ids = new Map<string, string>()
  for (const node of nodes) {
    const paraId = all(node, 'p').at(-1)?.getAttributeNS(W14, 'paraId')
    if (paraId) ids.set(paraId, attr(node, 'id'))
  }
  const threads = new Map<string, Element>()
  if (doc.has(threadsPart))
    for (const el of children(doc.root(threadsPart)))
      threads.set(el.getAttributeNS(W15, 'paraId') ?? '', el)
  const active = new Set<string>()
  const anchors = new Map<string, string>()
  for (const e of all(doc.body, '*')) {
    const id = attr(e, 'id')
    if (e.localName === 'commentRangeStart') {
      active.add(id)
      anchors.set(id, '')
    }
    if (e.localName === 'commentRangeEnd') active.delete(id)
    if (e.localName === 't')
      for (const c of active) anchors.set(c, anchors.get(c)! + (e.textContent || ''))
  }
  return Object.freeze(
    nodes.map((n) => {
      const id = attr(n, 'id')
      const parts = all(n, 'p')
      const ex = threads.get(parts.at(-1)?.getAttributeNS(W14, 'paraId') ?? '')
      return Object.freeze({
        id,
        author: attr(n, 'author'),
        text: parts.map((p) => content(p).text).join('\n'),
        anchor: anchors.get(id) ?? null,
        parentId: ids.get(ex?.getAttributeNS(W15, 'paraIdParent') ?? '') ?? null,
        resolved: ['1', 'true'].includes(ex?.getAttributeNS(W15, 'done') ?? '')
      })
    })
  )
}
function byId(doc: WordPackage, id: string) {
  const node =
    doc.has(commentsPart) &&
    children(commentsRoot(doc), 'comment').find((n) => attr(n, 'id') === id)
  if (!node) throw new DocumentError('COMMENT_NOT_FOUND')
  return node
}
export function addComment(
  doc: WordPackage,
  text: string,
  author: string,
  parent?: string,
  anchor?: Element[]
) {
  if (!text || typeof text !== 'string' || !author || typeof author !== 'string')
    throw new DocumentError('INVALID_COMMENT')
  const target = parent === undefined ? undefined : byId(doc, parent)
  doc.edit(commentsPart)
  const root = commentsRoot(doc)
  const id = String(
    children(root, 'comment').reduce((max, node) => Math.max(max, Number(attr(node, 'id')) + 1), 0)
  )
  const node = add(root, 'comment', { id, author, date: new Date().toISOString() })
  appendText(add(node, 'p'), text)
  if (target) {
    thread(doc, target)
    thread(doc, node, paragraphId(target))
  } else if (doc.has(threadsPart)) thread(doc, node)
  if (anchor) {
    const a = anchor[0],
      b = anchor.at(-1)!
    const owner = parentOf(a)!
    const tail = parentOf(b)!
    add(owner, 'commentRangeStart', { id }, a)
    const end = add(tail, 'commentRangeEnd', { id }, b.nextSibling)
    add(add(tail, 'r', {}, end.nextSibling), 'commentReference', { id })
  }
  return id
}
export function editComment(doc: WordPackage, id: string, value: string | boolean) {
  const node = byId(doc, id)
  doc.edit(commentsPart)
  if (typeof value === 'boolean') {
    thread(doc, node).setAttributeNS(W15, 'w15:done', value ? '1' : '0')
    return
  }
  const p = lastParagraph(node)
  for (const el of children(node, 'p')) if (el !== p) remove(el)
  for (const el of children(p)) if (el.localName !== 'pPr') remove(el)
  appendText(p, value)
}
export function deleteComment(doc: WordPackage, id: string) {
  const node = byId(doc, id)
  if (listComments(doc).some((c) => c.parentId === id))
    throw new DocumentError('COMMENT_HAS_REPLIES')
  doc.edit()
  doc.edit(commentsPart)
  if (doc.has(threadsPart)) remove(thread(doc, node))
  for (const tag of ['commentRangeStart', 'commentRangeEnd', 'commentReference'])
    for (const el of all(doc.body, tag)) if (attr(el, 'id') === id) remove(el)
  remove(node)
}

export type Change = { record: RevisionInfo; elements: Element[]; markers: Element[] }
const kinds: Record<string, RevisionInfo['kind']> = {
  ins: 'insert',
  del: 'delete',
  moveFrom: 'move',
  moveTo: 'move',
  rPrChange: 'text_format',
  pPrChange: 'paragraph_format'
}
export function revisions(doc: WordPackage) {
  const changes = new Map<string, Change>()
  const names = new Map<string, string>()
  const active = new Map<string, string>()
  const change = (id: string, kind: RevisionInfo['kind']): Change => {
    if (!changes.has(id))
      changes.set(id, {
        record: { id, kind, text: '', context: '', author: '' },
        elements: [],
        markers: []
      })
    return changes.get(id)!
  }
  for (const el of all(doc.body, '*')) {
    const name = el.localName
    const id = attr(el, 'id')
    if (!id) continue
    const marker = /^(moveFrom|moveTo)Range(Start|End)$/.exec(name)
    if (marker) {
      const dir = marker[1]
      const key = marker[2] === 'Start' ? 'move:' + attr(el, 'name') : names.get(dir + id)
      if (key) {
        if (marker[2] === 'Start') {
          names.set(dir + id, key)
          active.set(dir, key)
        } else active.delete(dir)
        change(key, 'move').markers.push(el)
      }
      continue
    }
    if (!Object.hasOwn(kinds, name)) continue
    const item = change(active.get(name) ?? id, kinds[name])
    item.elements.push(el)
    const p = ancestor(el, 'p')
    item.record.author = attr(el, 'author')
    item.record.context = p ? content(p).text : ''
    if (name !== 'moveFrom')
      item.record.text += all(el, '*')
        .filter((t) => t.localName === 't' || t.localName === 'delText')
        .map((t) => t.textContent)
        .join('')
  }
  return changes
}
export function decide(doc: WordPackage, id: string, accept: boolean) {
  const change = revisions(doc).get(id)
  if (!change) throw new DocumentError('REVISION_NOT_FOUND')
  if (
    change.record.kind === 'move' &&
    ['moveFrom', 'moveTo'].some((name) => !change.elements.some((el) => el.localName === name))
  )
    throw new DocumentError('INCOMPLETE_MOVE')
  for (const el of change.elements) {
    if (['trPr', 'numberingChange'].includes(parentOf(el)!.localName))
      throw new DocumentError('UNSUPPORTED_REVISION')
  }
  doc.edit()
  decideRevision(change, accept)
}

export function trackedReplace(
  doc: WordPackage,
  p: Element,
  start: number,
  end: number,
  text: string,
  author: string
) {
  if (typeof text !== 'string' || typeof author !== 'string' || !author)
    throw new DocumentError('INVALID_REVISION')
  doc.editNode(p)
  const runs = isolate(p, start, end)
  if (runs.some((r) => r.parentNode !== runs[0].parentNode))
    throw new DocumentError('UNSUPPORTED_TEXT_RANGE')
  let id = all(doc.body, '*').reduce((n, e) => Math.max(n, Number(attr(e, 'id')) || 0), 0) + 1
  const attrs = () => ({ id: id++, author, date: new Date().toISOString() })
  if (text) {
    const ins = add(parentOf(runs[0])!, 'ins', attrs(), runs[0])
    const run = appendText(ins, text)
    const style = first(runs[0], 'rPr')
    if (style) run.insertBefore(style.cloneNode(true), run.firstChild)
  }
  for (const r of runs) {
    const del = add(parentOf(r)!, 'del', attrs(), r)
    for (const t of all(r, 't')) {
      const d = add(r, 'delText', {}, t)
      d.textContent = t.textContent
      d.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve')
      remove(t)
    }
    del.appendChild(r)
  }
}

function paragraphMark(change: Element): Element | undefined {
  const properties = change.parentNode?.parentNode as Element | null
  if (
    !['ins', 'del'].includes(change.localName) ||
    (change.parentNode as Element)?.localName !== 'rPr' ||
    properties?.localName !== 'pPr'
  )
    return
  return properties.parentNode as Element
}
function joinedParagraph(change: Element, accept: boolean): Element | undefined {
  const paragraph = paragraphMark(change)
  if (!paragraph || accept !== (change.localName === 'del')) return
  let next = paragraph.nextSibling
  while (next && next.nodeType !== 1) next = next.nextSibling
  return (next as Element | null)?.localName === 'p' ? (next as Element) : undefined
}
function decideRevision(change: Change, accept: boolean) {
  for (const el of change.elements) {
    const parent = el.parentNode as Element | null
    if (!parent) continue
    if (change.record.kind === 'text_format' || change.record.kind === 'paragraph_format') {
      if (!accept) {
        const old = first(el, parent.localName)
        if (!old) throw new DocumentError('MISSING_REVISION_FORMAT')
        for (const child of children(parent)) if (child !== el) parent.removeChild(child)
        for (const child of children(old)) parent.insertBefore(child.cloneNode(true), el)
      }
      parent.removeChild(el)
    } else if (paragraphMark(el)) {
      const paragraph = paragraphMark(el)!
      const next = joinedParagraph(el, accept)
      parent.removeChild(el)
      if (next) {
        const before = children(next).find((child) => child.localName !== 'pPr') ?? null
        for (const child of children(paragraph))
          if (child.localName !== 'pPr') next.insertBefore(child, before)
        paragraph.parentNode?.removeChild(paragraph)
      }
    } else {
      const keep = accept === (el.localName === 'ins' || el.localName === 'moveTo')
      if (keep) {
        for (const tag of ['delText', 'delInstrText'])
          for (const deleted of Array.from(el.getElementsByTagNameNS(W, tag))) {
            const text = el.ownerDocument.createElementNS(
              W,
              tag === 'delText' ? 'w:t' : 'w:instrText'
            )
            for (const attr of Array.from(deleted.attributes))
              text.setAttributeNS(attr.namespaceURI, attr.name, attr.value)
            text.textContent = deleted.textContent
            deleted.parentNode?.replaceChild(text, deleted)
          }
        while (el.firstChild) parent.insertBefore(el.firstChild, el)
      }
      parent.removeChild(el)
    }
  }
  for (const marker of change.markers) marker.parentNode?.removeChild(marker)
}

export function addNote(doc: WordPackage, p: Element, kind: 'footnote' | 'endnote', text: string) {
  if (!['footnote', 'endnote'].includes(kind) || !text) throw new DocumentError('INVALID_NOTE')
  const tag = kind + 's',
    file = 'word/' + tag + '.xml'
  doc.editNode(p)
  if (!doc.has(file)) doc.register(file, wordType(tag), R + '/' + tag)
  const root = doc.root(file, '<w:' + tag + ' xmlns:w="' + W + '"/>')
  doc.edit(file)
  if (!children(root, kind).length) {
    for (const [id, type] of [
      [-1, 'separator'],
      [0, 'continuationSeparator']
    ] as const)
      add(add(add(add(root, kind, { id, type }), 'p'), 'r'), type)
  }
  const id = children(root, kind).reduce((n, e) => Math.max(n, Number(attr(e, 'id')) || 0), 0) + 1
  const note = add(add(root, kind, { id }), 'p')
  for (const block of [p, note]) {
    const run = add(block, 'r')
    add(add(run, 'rPr'), 'vertAlign', { val: 'superscript' })
    if (block === p) add(run, kind + 'Reference', { id })
    else add(run, kind + 'Ref')
  }
  appendText(note, ' ' + text)
  return id
}
