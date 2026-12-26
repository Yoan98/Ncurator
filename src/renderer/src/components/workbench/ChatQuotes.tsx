import { useEffect, useRef, useState, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { Popover } from 'antd'
import { LuChevronDown, LuCopy, LuMessageCirclePlus, LuQuote, LuX } from 'react-icons/lu'
import type { ChatQuote } from '../../../../shared/types'
import { t } from '../../i18n'

function selectedQuotes(root: HTMLElement, range: Range) {
  const parts: ChatQuote[] = []
  for (const el of root.querySelectorAll<HTMLElement>('[data-find-chat]')) {
    if (!range.intersectsNode(el)) continue
    const messageId = el.closest<HTMLElement>('[data-message-id]')?.dataset.messageId
    const role = el.dataset.findChat
    if (!messageId || (role !== 'user' && role !== 'assistant')) continue
    const part = document.createRange()
    part.selectNodeContents(el)
    if (el.contains(range.startContainer)) part.setStart(range.startContainer, range.startOffset)
    if (el.contains(range.endContainer)) part.setEnd(range.endContainer, range.endOffset)
    const text = part.toString().trim()
    if (!text) continue
    const before = document.createRange()
    before.selectNodeContents(el)
    before.setEnd(part.startContainer, part.startOffset)
    parts.push({
      role,
      messageId,
      text,
      offset: before.toString().length + part.toString().indexOf(text)
    })
  }
  return parts
}

type SelectionProps = {
  viewport: RefObject<HTMLElement | null>
  append: boolean
  onAsk: (parts: ChatQuote[], create: boolean) => void
}
export function ChatSelectionToolbar({ viewport, append, onAsk }: SelectionProps) {
  const [target, setTarget] = useState<{ x: number; y: number; parts: ChatQuote[] }>()
  const [more, setMore] = useState(false)
  const bar = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const clear = () => {
      setTarget(undefined)
      setMore(false)
    }
    const update = (event: PointerEvent | KeyboardEvent) => {
      if (bar.current?.contains(event.target as Node)) return
      if (event instanceof KeyboardEvent && event.key === 'Escape') {
        clear()
        return
      }
      const root = viewport.current
      const selection = window.getSelection()
      if (!root || !selection?.rangeCount || selection.isCollapsed) return clear()
      const range = selection.getRangeAt(0)
      if (!root.contains(range.commonAncestorContainer)) return clear()
      const parts = selectedQuotes(root, range)
      if (!parts.length) return clear()
      const bounds = range.getBoundingClientRect()
      setMore(false)
      setTarget({
        parts,
        x: Math.min(innerWidth - 112, Math.max(112, bounds.left + bounds.width / 2)),
        y: bounds.top > 52 ? bounds.top - 46 : bounds.bottom + 5
      })
    }
    document.addEventListener('pointerup', update)
    document.addEventListener('keyup', update)
    document.addEventListener('scroll', clear, true)
    window.addEventListener('resize', clear)
    return () => {
      document.removeEventListener('pointerup', update)
      document.removeEventListener('keyup', update)
      document.removeEventListener('scroll', clear, true)
      window.removeEventListener('resize', clear)
    }
  }, [viewport])
  if (!target) return null
  const ask = (create: boolean) => {
    onAsk(target.parts, create)
    window.getSelection()?.removeAllRanges()
    setTarget(undefined)
  }
  return createPortal(
    <div
      ref={bar}
      className="nc-ask-bar"
      style={{ left: target.x, top: target.y }}
      onMouseDown={(e) => e.preventDefault()}
    >
      <button
        title={t(($) => $.common.copy)}
        onClick={() => {
          void navigator.clipboard.writeText(target.parts.map((p) => p.text).join('\n'))
          setTarget(undefined)
        }}
      >
        <LuCopy />
      </button>
      <button onClick={() => ask(false)}>
        <LuMessageCirclePlus />
        {append ? t(($) => $.workbench.sideAdd) : t(($) => $.workbench.sideAsk)}
      </button>
      {append && (
        <button aria-label={t(($) => $.workbench.sideAskNew)} onClick={() => setMore(!more)}>
          <LuChevronDown />
        </button>
      )}
      {more && (
        <button className="nc-ask-new" onClick={() => ask(true)}>
          {t(($) => $.workbench.sideAskNew)}
        </button>
      )}
    </div>,
    document.body
  )
}

function jump(quote: ChatQuote) {
  const section = document.querySelector<HTMLElement>(
    '[data-message-id="' + CSS.escape(quote.messageId) + '"]'
  )
  if (!section) return
  const node =
    Array.from(section.querySelectorAll<HTMLElement>('[data-find-chat]')).find((item) =>
      item.textContent?.includes(quote.text)
    ) ?? section
  node.scrollIntoView({ block: 'center', behavior: 'smooth' })
  node.animate([{ backgroundColor: 'rgba(59,130,246,.18)' }, { backgroundColor: 'transparent' }], {
    duration: 1600
  })
  const offset = quote.offset ?? 0
  const start = node.textContent?.indexOf(quote.text, offset) ?? -1
  if (start < 0) return
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let pos = 0
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const end = pos + (n.textContent?.length ?? 0)
    if (pos <= start && start < end) range.setStart(n, start - pos)
    if (end >= start + quote.text.length) {
      range.setEnd(n, start + quote.text.length - pos)
      if ('highlights' in CSS) {
        CSS.highlights.set('nc-quote', new Highlight(range))
        window.setTimeout(() => CSS.highlights.delete('nc-quote'), 2200)
      }
      return
    }
    pos = end
  }
}

export function QuoteGroup({
  quotes,
  onChange
}: {
  quotes: ChatQuote[]
  onChange?: (quotes: ChatQuote[]) => void
}) {
  if (!quotes.length) return null
  return (
    <div className="nc-quote-group">
      <Popover
        placement="topLeft"
        trigger={['hover', 'click']}
        content={
          <div className="nc-quote-list">
            {quotes.map((quote, index) => (
              <div key={index} className="flex items-start gap-2">
                <button
                  type="button"
                  onClick={() => jump(quote)}
                  className="min-w-0 flex-1 whitespace-pre-wrap break-words text-left hover:underline"
                >
                  “{quote.text}”
                </button>
                {onChange && (
                  <button
                    type="button"
                    aria-label={t(($) => $.common.delete)}
                    onClick={() => onChange(quotes.filter((_, i) => i !== index))}
                  >
                    <LuX />
                  </button>
                )}
              </div>
            ))}
          </div>
        }
      >
        <button type="button" className="flex min-w-0 items-center gap-1.5">
          <LuQuote className="shrink-0" />
          <span className="truncate">{quotes[0]?.text}</span>
          {quotes.length > 1 && <span>+{quotes.length - 1}</span>}
        </button>
      </Popover>
      {onChange && (
        <button
          type="button"
          title={t(($) => $.workbench.sideClearQuotes)}
          onClick={() => onChange([])}
        >
          <LuX />
        </button>
      )}
    </div>
  )
}
