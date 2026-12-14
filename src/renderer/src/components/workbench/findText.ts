export type FindSession = { move: (backward: boolean) => void; dispose: () => void }
export type ReportMatches = (current: number, total: number) => void
export type FindTarget = (query: string, report: ReportMatches) => FindSession

export function indexedMatches<T>(
  matches: T[],
  report: ReportMatches,
  reveal: (item: T, index: number) => void,
  dispose: () => void
): FindSession {
  let index = 0
  const show = () => {
    report(matches.length ? index + 1 : 0, matches.length)
    if (matches.length) reveal(matches[index], index)
  }
  show()
  return {
    move(backward) {
      if (!matches.length) return
      index = (index + (backward ? -1 : 1) + matches.length) % matches.length
      show()
    },
    dispose
  }
}

// Map literal matches back to DOM positions, including words split by inline formatting.
export function matchRanges(root: Element, query: string): Range[] {
  const hits: Range[] = []
  if (!query) return hits
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu')
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let nodes: { node: Text; start: number }[] = []
  let text = ''
  let block: Element | null = null
  function flush() {
    let cursor = 0
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      const end = start + match[0].length
      while (nodes[cursor + 1]?.start <= start) cursor++
      const first = nodes[cursor]
      while (nodes[cursor + 1]?.start < end) cursor++
      const last = nodes[cursor]
      const range = new Range()
      range.setStart(first.node, start - first.start)
      range.setEnd(last.node, end - last.start)
      hits.push(range)
    }
    text = ''
    nodes = []
  }
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement
    if (
      !parent ||
      !node.nodeValue ||
      parent.closest(
        'script,style,button,textarea,select,[hidden],.vditor-toolbar,.vditor-preview,.nc-user-message-fade'
      )
    )
      continue
    const group = parent.closest('p,div,li,td,th,pre,h1,h2,h3,h4,h5,h6,text')
    if (group !== block) {
      flush()
      block = group
    }
    nodes.push({ node: node as Text, start: text.length })
    text += node.nodeValue
  }
  flush()
  return hits
}

export function clearHighlights(): void {
  CSS.highlights.delete('nc-find')
  CSS.highlights.delete('nc-find-active')
}
export function paintMatches(ranges: Range[], current: Range): void {
  const all = new Highlight()
  for (const range of ranges) all.add(range)
  CSS.highlights.set('nc-find', all)
  const active = new Highlight(current)
  active.priority = 1
  CSS.highlights.set('nc-find-active', active)
}

function revealRange(range: Range) {
  const element = range.startContainer.parentElement
  if (!element) return
  const mirror = element.closest('[data-find-mirror]')
  const editor = mirror?.nextElementSibling
  if (mirror && editor instanceof HTMLTextAreaElement) {
    const rect = range.getBoundingClientRect()
    const box = mirror.getBoundingClientRect()
    editor.scrollTop = mirror.scrollTop + rect.top - box.top - box.height / 2
    editor.scrollLeft = mirror.scrollLeft + rect.left - box.left - box.width / 2
    return
  }
  const folded = element
    .closest('[data-find-chat]')
    ?.parentElement?.parentElement?.querySelector<HTMLButtonElement>(
      'button[aria-expanded="false"]'
    )
  if (element.closest('[data-find-chat="user"]')) folded?.click()
  for (let el: HTMLElement | null = element; el; el = el.parentElement) {
    if (el.scrollHeight <= el.clientHeight || !/(auto|scroll)/.test(getComputedStyle(el).overflowY))
      continue
    const rect = range.getBoundingClientRect(),
      box = el.getBoundingClientRect()
    if (rect.top < box.top + 40 || rect.bottom > box.bottom)
      el.scrollTop += rect.top - box.top - box.height / 2
  }
}
export function searchDom(
  root: HTMLElement,
  chat: boolean,
  query: string,
  report: ReportMatches
): FindSession {
  let result: FindSession | undefined
  let frame = 0,
    timer = 0
  const scan = () => {
    const layers = root.querySelectorAll(
      chat
        ? '[data-find-chat]'
        : '[data-find-mirror],.vditor-ir .vditor-reset,.react-pdf__Page__textContent'
    )
    const targets =
      layers.length || chat
        ? Array.from(layers)
        : Array.from(root.querySelectorAll('[data-find-file]'))
    const ranges = targets.flatMap((target) => matchRanges(target, query))
    clearHighlights()
    result = indexedMatches(
      ranges,
      report,
      (range, index) => {
        if (index === 0) paintMatches(ranges, range)
        else CSS.highlights.set('nc-find-active', new Highlight(range))
        cancelAnimationFrame(frame)
        frame = requestAnimationFrame(() => revealRange(range))
      },
      clearHighlights
    )
  }
  scan()
  const observer = new MutationObserver(() => {
    clearTimeout(timer)
    timer = window.setTimeout(scan, 100)
  })
  observer.observe(root, { subtree: true, childList: true, characterData: true })
  return {
    move: (backward) => result?.move(backward),
    dispose() {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      observer.disconnect()
      result?.dispose()
    }
  }
}
