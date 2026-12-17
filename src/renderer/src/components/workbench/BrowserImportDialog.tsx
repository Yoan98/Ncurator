import { useState } from 'react'
import { Button, Modal, Select, Spin, Switch } from 'antd'
import { LuCircleCheck, LuCircleAlert, LuKeyRound, LuGlobe } from 'react-icons/lu'
import { t } from '../../i18n'

type Category = 'passwords' | 'sessions'

// The dialog only receives display metadata and category-level results.
export type BrowserImportSource = {
  id: string
  label: string
  categories: readonly Category[]
  run?: (selected: Category[]) => Promise<readonly Category[]>
}

// These choices keep the form usable without claiming that a profile was
// detected. Only a connected source can enable the import button.
const browserChoices: readonly BrowserImportSource[] = [
  { id: 'chrome', label: 'Google Chrome', categories: ['passwords', 'sessions'] },
  { id: 'edge', label: 'Microsoft Edge', categories: ['passwords', 'sessions'] }
]

type Props = { sources?: readonly BrowserImportSource[]; onClose: () => void }

export default function BrowserImportDialog({ sources = browserChoices, onClose }: Props) {
  const text = t(($) => $.workbench.browserData, { returnObjects: true })
  const available = sources.filter((entry) => entry.categories.length)
  const [sourceId, setSourceId] = useState(available[0]?.id)
  const source = available.find((entry) => entry.id === sourceId)
  const [selected, setSelected] = useState<readonly Category[]>(source?.categories ?? [])
  const [completed, setCompleted] = useState<Category[]>([])
  const [busy, setBusy] = useState(false)
  const [results, setResults] = useState(false)
  const remaining = selected.filter((item) => !completed.includes(item))
  const close = t(($) => $.common.close)

  // A still-running native menu can predate the renderer after a hot reload.
  if (!source) {
    return (
      <Modal
        open
        centered
        width={420}
        title={text.importTitle}
        onCancel={onClose}
        footer={
          <Button type="primary" onClick={onClose}>
            {close}
          </Button>
        }
      >
        <p>{text.unavailable}</p>
      </Modal>
    )
  }

  const run = async () => {
    if (!source.run || busy || !remaining.length) return
    setBusy(true)
    setResults(true)
    try {
      const imported = await source.run(remaining)
      setCompleted([...completed, ...remaining.filter((item) => imported.includes(item))])
    } catch {
      // Keep successful categories on retry. Only unconfirmed items stay pending.
    } finally {
      setBusy(false)
    }
  }

  const resultTitle = !remaining.length
    ? text.complete
    : completed.length
      ? text.partial
      : text.failed
  const title = busy ? text.importing : results ? resultTitle : text.importTitle
  return (
    <Modal
      open
      centered
      width={500}
      title={title}
      onCancel={onClose}
      closable={!busy}
      keyboard={!busy}
      maskClosable={!busy}
      footer={
        results ? (
          <>
            {!busy && remaining.length > 0 && (
              <Button onClick={run}>{t(($) => $.common.retry)}</Button>
            )}
            <Button type="primary" onClick={onClose} disabled={busy}>
              {text.done}
            </Button>
          </>
        ) : (
          <>
            <Button onClick={onClose}>{text.cancel}</Button>
            <Button type="primary" disabled={!source.run || !selected.length} onClick={run}>
              {text.start}
            </Button>
          </>
        )
      }
    >
      {!results && (
        <>
          <p className="text-[var(--notion-text-soft)]">{text.choose}</p>
          <div className="my-3 flex items-center gap-3">
            <span>{text.from}</span>
            <Select
              className="min-w-0 flex-1"
              aria-label={text.from}
              value={source.id}
              options={available.map(({ id, label }) => ({ value: id, label }))}
              onChange={(id) => {
                setSourceId(id)
                setSelected(available.find((entry) => entry.id === id)?.categories ?? [])
              }}
            />
          </div>
        </>
      )}
      <div className="rounded-[10px] border border-[var(--notion-line)] px-4" aria-live="polite">
        {(results ? selected : source.categories).map((item) => {
          const Icon = item === 'passwords' ? LuKeyRound : LuGlobe
          const success = completed.includes(item)
          return (
            <div
              key={item}
              className="flex h-11 items-center gap-3 border-b border-[var(--notion-line)] last:border-0"
            >
              <Icon size={17} className="text-[var(--notion-text-soft)]" />
              <span className="flex-1">{text[item]}</span>
              {!results ? (
                <Switch
                  aria-label={text[item]}
                  checked={selected.includes(item)}
                  onChange={(checked) =>
                    setSelected(
                      checked ? [...selected, item] : selected.filter((key) => key !== item)
                    )
                  }
                />
              ) : success ? (
                <LuCircleCheck
                  aria-label={text.complete}
                  className="text-[var(--notion-text-soft)]"
                />
              ) : busy ? (
                <Spin size="small" />
              ) : (
                <LuCircleAlert aria-label={text.failed} className="text-[var(--notion-warning)]" />
              )}
            </div>
          )
        })}
      </div>
      {!source.run && (
        <p className="mt-3 text-[13px] text-[var(--notion-text-soft)]">{text.unavailable}</p>
      )}
    </Modal>
  )
}
