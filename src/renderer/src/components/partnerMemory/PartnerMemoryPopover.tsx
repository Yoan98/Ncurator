import { lazy, Suspense, useState } from 'react'
import { Popover, Spin, Tooltip } from 'antd'
import { LuBrain, LuCheck, LuRotateCw } from 'react-icons/lu'
import { PARTNER_MEMORY_LIMITS, type MemoryScope } from '../../../../shared/partnerMemory'
import { t } from '../../i18n'
import { partnerMemorySelectors as selectors } from '../../testing/selectors'
import { usePartnerMemory, type MemoryEditorState } from './usePartnerMemory'
import './partnerMemory.css'

const MemoryTextEditor = lazy(() => import('./MemoryTextEditor'))

function memoryNote(entry: MemoryEditorState, enabled: boolean, name: string): string {
  if (entry.scope === 'global') {
    return enabled
      ? t(($) => $.partnerMemory.globalHelp)
      : t(($) => $.partnerMemory.globalDisabled, { name })
  }
  if (!enabled) return t(($) => $.partnerMemory.disabled, { name })
  return entry.memory.draft !== null
    ? t(($) => $.partnerMemory.draftHelp, { name })
    : t(($) => $.partnerMemory.partnerHelp, { name })
}

function saveStatus(entry: MemoryEditorState): string {
  if (entry.error) return entry.error
  if (entry.saving || entry.dirty) return t(($) => $.partnerMemory.saving)
  if (!entry.saved) return ''
  return entry.memory.draft !== null
    ? t(($) => $.partnerMemory.draftSaved)
    : t(($) => $.partnerMemory.saved)
}

export default function PartnerMemoryPopover({
  partnerId,
  partnerName
}: {
  partnerId: string
  partnerName: string
}) {
  const memory = usePartnerMemory(partnerId)
  const [open, setOpen] = useState(false)
  const [tab, setTab] = useState<MemoryScope>('partner')
  const pending = memory.entries.some((entry) => entry.memory.draft !== null)
  const openChanged = (next: boolean): void => {
    if (next) setTab('partner')
    else memory.flush()
    setOpen(next)
  }
  const activeEntry = memory.entries.find((entry) => entry.scope === tab)
  const content = (
    <div
      className="nc-memory-panel"
      data-testid={selectors.panel}
      onKeyDownCapture={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation()
          openChanged(false)
        }
      }}
    >
      <div className="nc-memory-toolbar">
        <div className="nc-memory-tabs" role="tablist" aria-label={t(($) => $.partnerMemory.title)}>
          {memory.entries.map(({ memory: item, scope }) => (
            <button
              key={scope}
              type="button"
              role="tab"
              id={`memory-tab-${scope}`}
              aria-controls={`memory-pane-${scope}`}
              aria-selected={tab === scope}
              className="nc-memory-tab"
              onClick={() => setTab(scope)}
              data-testid={`${selectors.tabPrefix}-${scope}`}
            >
              {scope === 'partner'
                ? t(($) => $.partnerMemory.partner)
                : t(($) => $.partnerMemory.global)}
              {item.draft !== null && (
                <span
                  className="nc-memory-dot tab"
                  data-testid={`${selectors.tabDotPrefix}-${scope}`}
                />
              )}
            </button>
          ))}
        </div>
        {activeEntry && activeEntry.memory.draft !== null && (
          <div className="nc-memory-review" data-testid={selectors.review}>
            <button
              type="button"
              disabled={activeEntry.dirty || activeEntry.saving}
              onClick={() => void memory.review('reject', activeEntry.memory.revision)}
              data-testid={selectors.reject}
            >
              {t(($) => $.partnerMemory.reject)}
            </button>
            <button
              className="nc-memory-accept"
              type="button"
              disabled={activeEntry.dirty || activeEntry.saving}
              onClick={() => void memory.review('accept', activeEntry.memory.revision)}
              data-testid={selectors.accept}
            >
              <LuCheck />
              {t(($) => $.partnerMemory.accept)}
            </button>
          </div>
        )}
      </div>
      {memory.error && (
        <div role="alert" className="nc-memory-status error">
          {memory.error}
          <button type="button" onClick={memory.retry} aria-label={t(($) => $.partnerMemory.retry)}>
            <LuRotateCw />
          </button>
        </div>
      )}
      {!memory.entries.length && !memory.error && (
        <div className="p-6">
          <Spin size="small" />
        </div>
      )}
      {memory.entries.map((entry) => {
        const { memory: item, scope } = entry
        const label =
          scope === 'partner' ? t(($) => $.partnerMemory.partner) : t(($) => $.partnerMemory.global)
        return (
          <div
            key={scope}
            role="tabpanel"
            id={`memory-pane-${scope}`}
            aria-labelledby={`memory-tab-${scope}`}
            hidden={tab !== scope}
            data-testid={`${selectors.panePrefix}-${scope}`}
          >
            <p className="nc-memory-note">{memoryNote(entry, memory.enabled, partnerName)}</p>
            <Suspense
              fallback={
                <div className="p-6">
                  <Spin size="small" />
                </div>
              }
            >
              <MemoryTextEditor
                text={entry.text}
                confirmed={item.confirmed}
                pending={item.draft !== null}
                active={open && tab === scope}
                label={label}
                placeholder={
                  scope === 'partner'
                    ? t(($) => $.partnerMemory.partnerPlaceholder)
                    : t(($) => $.partnerMemory.globalPlaceholder)
                }
                onChange={(text, previous) => memory.edit(scope, text, previous)}
              />
            </Suspense>
            <div className={`nc-memory-status ${entry.error ? 'error' : ''}`}>
              <span role="status">{saveStatus(entry)}</span>
              {entry.error && (
                <button
                  type="button"
                  onClick={memory.retry}
                  aria-label={t(($) => $.partnerMemory.retry)}
                >
                  <LuRotateCw />
                </button>
              )}
              <span className="ml-auto tabular-nums">
                {[...entry.text].length} / {PARTNER_MEMORY_LIMITS[scope]}
              </span>
            </div>
          </div>
        )
      })}
    </div>
  )
  return (
    <Popover
      open={open}
      onOpenChange={openChanged}
      content={content}
      trigger="click"
      placement="bottomRight"
      overlayClassName="nc-memory-popover"
      destroyTooltipOnHide={false}
    >
      <Tooltip title={open ? undefined : t(($) => $.partnerMemory.title)} placement="bottom">
        <button
          type="button"
          className="nc-topbar-action"
          aria-label={t(($) => $.partnerMemory.title)}
          aria-expanded={open}
          data-testid={selectors.trigger}
        >
          <LuBrain className="h-[18px] w-[18px]" />
          {pending && <span className="nc-memory-dot" data-testid={selectors.dot} />}
        </button>
      </Tooltip>
    </Popover>
  )
}
