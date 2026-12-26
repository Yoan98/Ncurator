import { LuMessageCirclePlus } from 'react-icons/lu'
import { useEffect, useId, useRef, useState } from 'react'
import {
  LuChevronRight,
  LuCornerDownLeft,
  LuFolder,
  LuGlobe,
  LuHistory,
  LuSearch,
  LuX
} from 'react-icons/lu'
import FileIcon from '../FileIcon'
import type { FileReference } from '../../../../shared/types'
import { t } from '../../i18n'
import { resourceChoices, type HistoryItem, type ResourceChoice } from '../../../../shared/workbench/resourceSearch'

type Props = {
  ownerId: string
  onChat: () => void
  onFiles: () => void
  onBrowser: (url?: string) => void
  onFile: (path: string, name: string) => void
}

const icons = { file: FileIcon, address: LuGlobe, history: LuHistory, search: LuSearch }

function describe(choice: ResourceChoice, query: string) {
  switch (choice.kind) {
    case 'file': {
      const { name, relativePath, absolutePath } = choice.file
      const parent = relativePath.replace(/[^/\\]+$/, '').replace(/[/\\]$/, '')
      const folder = absolutePath.split(/[/\\]/).at(-2)
      return [name, parent || folder]
    }
    case 'history':
      return [choice.title, choice.url === choice.title ? undefined : choice.url]
    case 'address':
      return [t(($) => $.workbench.openAddress, { value1: query })]
    case 'search':
      return [t(($) => $.workbench.searchOnWeb, { value1: query })]
  }
}

export default function WorkbenchNewTab({ ownerId, onChat, onFiles, onBrowser, onFile }: Props) {
  const [input, setInput] = useState('')
  const [history, setHistory] = useState<HistoryItem[]>([])
  const [results, setResults] = useState<{ query: string; files: FileReference[] }>()
  const [index, setIndex] = useState(0)
  const [dismissed, setDismissed] = useState(false)
  const field = useRef<HTMLInputElement>(null)
  const listId = useId()
  const query = input.trim()
  const open = Boolean(query) && !dismissed
  const pending = results?.query !== query
  const choices = resourceChoices(query, pending ? [] : results.files, history)
  const enterPending = useRef(false)

  useEffect(() => {
    let cancelled = false
    void window.api
      .browserTabList({ ownerId, includeHistory: true })
      .then((response) => {
        if (!cancelled) setHistory(response.history ?? [])
      })
      .catch((error) => console.error('[Browser history]', error))
    return () => {
      cancelled = true
    }
  }, [ownerId])

  useEffect(() => {
    if (!query) return
    let cancelled = false
    const timer = window.setTimeout(async () => {
      try {
        const response = await window.api.referenceItemList({
          referenceKinds: ['file'],
          query,
          offset: 0,
          limit: 20
        })
        const files = response.items.filter((item): item is FileReference => item.kind === 'file')
        if (!cancelled) setResults({ query, files })
      } catch (error) {
        if (cancelled) return
        console.error('[Workspace search]', error)
        enterPending.current = false
        setResults({ query, files: [] })
      }
    }, 120)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [query])

  const choose = (item: ResourceChoice) => {
    enterPending.current = false
    if (item.kind === 'file') onFile(item.file.absolutePath, item.file.name)
    else onBrowser(item.url)
  }

  useEffect(() => {
    if (open && !pending && enterPending.current && choices[0]) choose(choices[0])
  })

  const change = (value: string) => {
    enterPending.current = false
    setInput(value)
    setIndex(0)
    setDismissed(false)
  }

  return (
    <div className="nc-new-tab" data-testid="workbench-new-tab">
      <div className="nc-new-tab-body">
        <div className="nc-new-tab-search">
          <LuSearch aria-hidden />
          <input
            ref={field}
            autoFocus
            autoComplete="off"
            spellCheck={false}
            role="combobox"
            aria-autocomplete="list"
            aria-label={t(($) => $.workbench.searchResources)}
            aria-expanded={open}
            aria-controls={listId}
            aria-activedescendant={open ? listId + '-' + index : undefined}
            placeholder={t(($) => $.workbench.searchResources)}
            value={input}
            onChange={(event) => change(event.target.value)}
            onClick={() => setDismissed(false)}
            onKeyDown={(event) => {
              if (event.nativeEvent.isComposing || event.keyCode === 229) return
              if (event.key === 'Escape') {
                enterPending.current = false
                if (open) setDismissed(true)
                else change('')
                return
              }
              if (!choices.length || !['Enter', 'ArrowUp', 'ArrowDown'].includes(event.key)) return
              event.preventDefault()
              if (dismissed) {
                setDismissed(false)
                return
              }
              if (event.key === 'Enter') {
                if (pending && index === 0) enterPending.current = true
                else if (choices[index]) choose(choices[index])
                return
              }
              enterPending.current = false
              const next =
                (index + (event.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length
              setIndex(next)
              document.getElementById(listId + '-' + next)?.scrollIntoView({ block: 'nearest' })
            }}
          />
          {input && (
            <button
              type="button"
              aria-label={t(($) => $.workbench.clear)}
              onClick={() => {
                change('')
                field.current?.focus()
              }}
            >
              <LuX />
            </button>
          )}
        </div>
        {open ? (
          <div className="nc-new-tab-options" role="listbox" id={listId} aria-busy={pending}>
            {choices.map((item, i) => {
              const Icon = icons[item.kind]
              const [title, detail] = describe(item, query)
              return (
                <button
                  key={item.kind + (item.kind === 'file' ? item.file.absolutePath : item.url)}
                  id={listId + '-' + i}
                  type="button"
                  role="option"
                  aria-selected={index === i}
                  data-kind={item.kind}
                  title={item.kind === 'file' ? item.file.absolutePath : detail || title}
                  onPointerMove={() => setIndex(i)}
                  onFocus={() => {
                    enterPending.current = false
                    setIndex(i)
                  }}
                  onClick={() => choose(item)}
                >
                  <Icon name={item.kind === 'file' ? item.file.name : undefined} aria-hidden />
                  <span className="nc-new-tab-match">
                    <span className="truncate">{title}</span>
                    {detail && <small className="truncate">{detail}</small>}
                  </span>
                  <LuCornerDownLeft className={index === i ? '' : 'invisible'} aria-hidden />
                </button>
              )
            })}
          </div>
        ) : (
          <div className="nc-new-tab-links">
            <button type="button" onClick={onFiles} data-testid="workbench-new-tab-file">
              <LuFolder aria-hidden />
              {t(($) => $.common.file)}
              <LuChevronRight aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => onBrowser()}
              data-testid="workbench-new-tab-browser"
            >
              <LuGlobe aria-hidden />
              {t(($) => $.workbench.browser)}
              <LuChevronRight aria-hidden />
            </button>
            {ownerId && (
              <button type="button" onClick={onChat} data-testid="workbench-new-tab-chat">
                <LuMessageCirclePlus aria-hidden />
                {t(($) => $.workbench.sideNew)}
                <LuChevronRight aria-hidden />
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
