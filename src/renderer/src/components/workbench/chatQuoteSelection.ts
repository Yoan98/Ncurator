import type { ChatQuote } from '../../../../shared/types'

const quoteSource = '[data-quote-source]'

// Range offsets refer to DOM text. Visible line breaks between paragraphs do not count as offsets.
function selectedText(part: Range, selection: Selection) {
  const range = selection.getRangeAt(0)
  if (
    part.compareBoundaryPoints(Range.START_TO_START, range) === 0 &&
    part.compareBoundaryPoints(Range.END_TO_END, range) === 0
  )
    return selection.toString()
  const fragment = part.cloneContents()
  for (const block of fragment.querySelectorAll('br,p,li,pre,tr,h1,h2,h3,h4,h5,h6')) {
    if (block.tagName === 'BR' || block.nextSibling) block.after('\n')
  }
  return fragment.textContent ?? ''
}

export function selectedQuotes(root: HTMLElement, selection: Selection): ChatQuote[] {
  const parts: ChatQuote[] = []
  if (!selection.rangeCount || selection.isCollapsed) return parts
  const range = selection.getRangeAt(0)
  for (const el of root.querySelectorAll<HTMLElement>(quoteSource)) {
    if (!range.intersectsNode(el)) continue
    const messageId = el.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    if (!messageId) continue
    const part = document.createRange()
    part.selectNodeContents(el)
    if (el.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset)
    if (el.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset)
    const text = selectedText(part, selection)
    if (!text.trim()) continue
    const before = document.createRange()
    before.selectNodeContents(el)
    before.setEnd(part.startContainer, part.startOffset)
    parts.push({
      messageId,
      source: el.dataset.quoteSource,
      text,
      offset: before.toString().length,
      length: part.toString().length
    })
  }
  return parts
}

function highlight(node: HTMLElement, quote: ChatQuote) {
  const content = node.textContent ?? ''
  const offset = quote.offset ?? 0
  const exact = content.indexOf(quote.text, offset)
  const start = exact >= 0 ? exact : offset
  const end = start + (exact >= 0 ? quote.text.length : (quote.length ?? quote.text.length))
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let pos = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const next = pos + (n.textContent?.length ?? 0)
    if (pos <= start && start < next) range.setStart(n, start - pos)
    if (next >= end) {
      range.setEnd(n, end - pos)
      const scroller = node.closest('.nc-document-scroll')
      if (scroller) {
        const rect = range.getBoundingClientRect()
        const viewport = scroller.getBoundingClientRect()
        scroller.scrollBy({
          top: rect.top - viewport.top - Math.max(0, (viewport.height - rect.height) / 2),
          behavior: 'smooth'
        })
      } else node.scrollIntoView({ block: 'center' })
      if ('highlights' in CSS) {
        const mark = new Highlight(range)
        CSS.highlights.set('nc-quote', mark)
        window.setTimeout(() => {
          if (CSS.highlights.get('nc-quote') === mark) CSS.highlights.delete('nc-quote')
        }, 2200)
      }
      return
    }
    pos = next
  }
  node.scrollIntoView({ block: 'center', behavior: 'smooth' })
}

// A collapsed process only mounts its full narrative after expansion.
export function revealQuote(quote: ChatQuote, root: HTMLElement | null): boolean {
  const section = root?.querySelector<HTMLElement>(
    `[data-message-id="${CSS.escape(quote.messageId)}"]`
  )
  if (!section) return false
  const process = quote.source?.startsWith('process:')
  const toggle = process ? '[data-quote-expand="process"]' : '[aria-controls]'
  if (process || quote.source === 'body') {
    section.querySelector<HTMLButtonElement>(`${toggle}[aria-expanded="false"]`)?.click()
  }
  requestAnimationFrame(() => {
    const sources = Array.from(section.querySelectorAll<HTMLElement>(quoteSource)).filter(
      (el) => el.closest('[data-message-id]') === section
    )
    const node =
      sources.find((el) => el.dataset.quoteSource === quote.source) ??
      sources.find((el) => el.textContent?.includes(quote.text))
    if (node) highlight(node, quote)
    else section.scrollIntoView({ block: 'center', behavior: 'smooth' })
  })
  return true
}
