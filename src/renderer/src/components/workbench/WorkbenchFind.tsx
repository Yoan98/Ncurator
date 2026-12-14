import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import {
  PiMagnifyingGlass,
  PiChatCircle,
  PiFile,
  PiGlobe,
  PiCaretDown,
  PiCaretUp,
  PiX
} from 'react-icons/pi'
import { FindContext, type Register } from './useFindTarget'
import { t } from '../../i18n'
import { searchDom, type FindSession, type FindTarget } from './findText'

type Scope = 'chat' | 'file' | 'web'
type Props = {
  children: React.ReactNode
  resource: 'file' | 'web' | null
  resourceId: string | null
  partnerId: string | null
  chat: React.RefObject<HTMLDivElement | null>
  panel: React.RefObject<HTMLDivElement | null>
  loadEarlier?: () => Promise<void>
  oldest?: string
  onSearchChat: () => void
}

export default function WorkbenchFind({
  children,
  resource,
  resourceId,
  partnerId,
  chat,
  panel,
  loadEarlier,
  oldest,
  onSearchChat
}: Props) {
  const [scope, setScope] = useState<Scope | null>(null)
  const [value, setValue] = useState('')
  const [query, setQuery] = useState('')
  const [count, setCount] = useState([0, 0])
  const [target, setTarget] = useState<FindTarget | null>(null)
  const register = useCallback<Register>((adapter) => {
    setTarget(() => adapter)
    return () => setTarget((prev) => (prev === adapter ? null : prev))
  }, [])
  const input = useRef<HTMLInputElement>(null)
  const session = useRef<FindSession | null>(null)
  const last = useRef<Scope>('chat')
  const returnTo = useRef<HTMLElement | null>(null)
  const text = t(($) => $.workbench.findBar, { returnObjects: true })
  const close = useCallback(() => {
    setScope(null)
    if (returnTo.current?.isConnected) returnTo.current.focus({ preventScroll: true })
    returnTo.current = null
  }, [])
  useLayoutEffect(() => {
    setScope(null)
    setValue('')
    setQuery('')
    last.current = resource ?? 'chat'
  }, [resourceId, partnerId, resource])
  useEffect(() => {
    const remember = (event: Event) => {
      if (!(event.target instanceof Element) || event.target.closest('[data-workbench-find]'))
        return
      last.current = resource && panel.current?.contains(event.target) ? resource : 'chat'
    }
    const open = (next: Scope) => {
      const el = document.activeElement
      if (el instanceof HTMLElement && !el.closest('[data-workbench-find]')) {
        returnTo.current = el
        const selection = (
          el instanceof HTMLTextAreaElement
            ? el.value.slice(el.selectionStart, el.selectionEnd)
            : window.getSelection()?.toString()
        )?.trim()
        if (selection && selection.length < 256 && !selection.includes('\n')) setValue(selection)
      }
      last.current = next
      setScope(next)
      requestAnimationFrame(() => {
        input.current?.focus()
        input.current?.select()
      })
    }
    const key = (event: KeyboardEvent) => {
      if (
        event.isComposing ||
        event.altKey ||
        event.shiftKey ||
        !(event.ctrlKey || event.metaKey) ||
        event.key.toLowerCase() !== 'f'
      )
        return
      if (document.querySelector('.ant-modal-wrap:not([style*="display: none"])')) return
      event.preventDefault()
      event.stopImmediatePropagation()
      open(last.current === 'chat' ? 'chat' : (resource ?? 'chat'))
    }
    const dismiss = () => {
      setScope(null)
      returnTo.current = null
    }
    window.addEventListener('ncurator:close-find', dismiss)
    const openFile = () => {
      if (resource) open(resource)
    }
    window.addEventListener('ncurator:find-resource', openFile)
    window.addEventListener('pointerdown', remember, true)
    window.addEventListener('focusin', remember, true)
    window.addEventListener('keydown', key, true)
    return () => {
      window.removeEventListener('ncurator:close-find', dismiss)
      window.removeEventListener('ncurator:find-resource', openFile)
      window.removeEventListener('pointerdown', remember, true)
      window.removeEventListener('focusin', remember, true)
      window.removeEventListener('keydown', key, true)
    }
  }, [resource, panel])
  useEffect(() => {
    const timer = setTimeout(() => setQuery(value), 80)
    return () => clearTimeout(timer)
  }, [value])
  const activeChat = scope === 'chat' && !!query
  const requested = useRef<string | undefined>(undefined)
  useEffect(() => {
    if (!activeChat) {
      requested.current = undefined
      return
    }
    onSearchChat()
    if (loadEarlier && oldest && requested.current !== oldest) {
      requested.current = oldest
      void loadEarlier()
    }
  }, [activeChat, loadEarlier, oldest, onSearchChat])
  useEffect(() => {
    setCount([0, 0])
    if (!scope || !query) return
    const root = scope === 'chat' ? chat.current : panel.current
    if (!root) return
    const report = (current: number, total: number) => setCount([current, total])
    const current =
      scope !== 'chat' && target
        ? target(query, report)
        : searchDom(root, scope === 'chat', query, report)
    session.current = current
    return () => {
      session.current = null
      current.dispose()
    }
  }, [scope, query, target, chat, panel])
  const move = (backward: boolean) => {
    session.current?.move(backward)
    input.current?.focus()
  }
  const button = (
    label: string,
    icon: React.ReactNode,
    click: () => void,
    pressed?: boolean,
    disabled = false
  ) => (
    <button
      type="button"
      key={label}
      aria-label={label}
      title={label}
      aria-pressed={pressed}
      disabled={disabled}
      onMouseDown={(e) => e.preventDefault()}
      onClick={click}
    >
      {icon}
    </button>
  )
  return (
    <FindContext.Provider value={register}>
      {children}
      {scope && (
        <div
          role="search"
          data-workbench-find={scope}
          className="nc-find-bar"
          onKeyDown={(e) => {
            e.stopPropagation()
            if (e.nativeEvent.isComposing) return
            if (e.key === 'Escape') {
              e.preventDefault()
              close()
            }
            if (e.key === 'Enter' && e.target === input.current) {
              e.preventDefault()
              move(e.shiftKey)
            }
          }}
        >
          <PiMagnifyingGlass size={16} />
          <input
            ref={input}
            value={value}
            autoFocus
            aria-label={text[scope]}
            placeholder={text[scope]}
            onChange={(e) => setValue(e.target.value)}
          />
          {value && (
            <>
              <span aria-live="polite" className="text-xs tabular-nums">
                {count[0]}/{count[1]}
              </span>
              {button(text.prev, <PiCaretUp />, () => move(true), undefined, !count[1])}
              {button(text.next, <PiCaretDown />, () => move(false), undefined, !count[1])}
            </>
          )}
          {resource &&
            (['chat', resource] as const).map((kind) =>
              button(
                text[kind],
                kind === 'chat' ? <PiChatCircle /> : kind === 'file' ? <PiFile /> : <PiGlobe />,
                () => {
                  last.current = kind
                  setScope(kind)
                  input.current?.focus()
                },
                scope === kind
              )
            )}
          <span className="mx-1 h-4 border-l border-[var(--notion-line-strong)]" />
          {button(text.close, <PiX />, close)}
        </div>
      )}
    </FindContext.Provider>
  )
}
