import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import { Popover } from 'antd'
import { LuChevronDown, LuQuote, LuX } from 'react-icons/lu'
import type { ChatQuote } from '../../../../shared/types'
import { t } from '../../i18n'
import { selectedQuotes, revealQuote } from './chatQuoteSelection'

const QuoteJump = createContext<(quote: ChatQuote) => void>(() => {})

export function QuoteNavigation({
  children,
  partnerId,
  oldest,
  loadEarlier,
  pauseFollow
}: {
  children: ReactNode
  partnerId: string | null
  oldest?: string
  loadEarlier?: () => Promise<void>
  pauseFollow: () => void
}) {
  const [pending, setPending] = useState<{ owner: string | null; quote: ChatQuote }>()
  const attempted = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!pending) return
    if (pending.owner !== partnerId || revealQuote(pending.quote)) {
      setPending(undefined)
      return
    }
    if (!loadEarlier || !oldest || attempted.current === oldest) return
    attempted.current = oldest
    void loadEarlier()
  }, [pending, oldest, partnerId, loadEarlier])
  const jump = useCallback(
    (quote: ChatQuote) => {
      pauseFollow()
      attempted.current = undefined
      setPending({ owner: partnerId, quote })
    },
    [partnerId, pauseFollow]
  )
  return <QuoteJump.Provider value={jump}>{children}</QuoteJump.Provider>
}

type SelectionProps = {
  viewport: RefObject<HTMLElement | null>
  append: boolean
  onAdd: (parts: ChatQuote[]) => void
  onAsk: (parts: ChatQuote[], create: boolean) => void
}
export function ChatSelectionToolbar({ viewport, append, onAdd, onAsk }: SelectionProps) {
  const [target, setTarget] = useState<{ range: Range; parts: ChatQuote[] }>()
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
      const parts = selectedQuotes(root, selection)
      if (!parts.length) return clear()
      setMore(false)
      setTarget({ range, parts })
    }
    document.addEventListener('pointerup', update)
    document.addEventListener('keyup', update)
    window.addEventListener('resize', clear)
    return () => {
      document.removeEventListener('pointerup', update)
      document.removeEventListener('keyup', update)
      window.removeEventListener('resize', clear)
    }
  }, [viewport])
  // A split-pane resize or focus change in the other composer may reflow the selection.
  useLayoutEffect(() => {
    const menu = bar.current
    const root = viewport.current
    const scroller = root?.parentElement
    if (!target || !menu || !root || !scroller) return
    const position = () => {
      const bounds = target.range.getBoundingClientRect()
      const area = scroller.getBoundingClientRect()
      if (bounds.bottom < area.top || bounds.top > area.bottom || target.range.collapsed) {
        setTarget(undefined)
        return
      }
      const inset = menu.offsetWidth / 2 + 6
      const x = Math.min(
        area.right - inset,
        Math.max(area.left + inset, bounds.left + bounds.width / 2)
      )
      const above = bounds.top - menu.offsetHeight - 5
      const y =
        above >= area.top ? above : Math.min(bounds.bottom + 5, area.bottom - menu.offsetHeight)
      menu.style.left = `${x}px`
      menu.style.top = `${y}px`
    }
    position()
    const observer = new ResizeObserver(position)
    observer.observe(root)
    scroller.addEventListener('scroll', position, true)
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', position, true)
    }
  }, [target, viewport])
  if (!target) return null
  const add = (destination: 'main' | 'side' | 'new') => {
    if (destination === 'main') onAdd(target.parts)
    else onAsk(target.parts, destination === 'new')
    window.getSelection()?.removeAllRanges()
    setTarget(undefined)
  }
  return createPortal(
    <div ref={bar} className="nc-ask-bar" onMouseDown={(e) => e.preventDefault()}>
      <button type="button" onClick={() => add('main')}>
        {t(($) => $.workbench.addToChat)}
      </button>
      <button type="button" onClick={() => add('side')}>
        {append ? t(($) => $.workbench.sideAdd) : t(($) => $.workbench.sideAsk)}
      </button>
      {append && (
        <button
          type="button"
          aria-label={t(($) => $.workbench.sideAskNew)}
          onClick={() => setMore(!more)}
        >
          <LuChevronDown />
        </button>
      )}
      {more && (
        <button type="button" className="nc-ask-new" onClick={() => add('new')}>
          {t(($) => $.workbench.sideAskNew)}
        </button>
      )}
    </div>,
    document.body
  )
}

export function QuoteGroup({
  quotes,
  onChange
}: {
  quotes: ChatQuote[]
  onChange?: (quotes: ChatQuote[]) => void
}) {
  const jump = useContext(QuoteJump)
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
