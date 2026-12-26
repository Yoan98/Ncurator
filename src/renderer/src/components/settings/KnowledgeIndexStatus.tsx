import { Tooltip, Dropdown } from 'antd'
import { HiOutlineQuestionMarkCircle } from 'react-icons/hi2'
import { LuEllipsis, LuCircleAlert, LuCircleCheck, LuClock } from 'react-icons/lu'
import { getRendererRuntime, t } from '../../i18n'
import { importSelectors } from '../../testing/selectors'

type IndexStatusProps = {
  onClear?: () => void
  source: 'file' | 'web'
  pending: number
  failed: number
  stale: number
  complete: boolean
}

export function KnowledgeIndexStatus({
  source,
  onClear,
  pending,
  failed,
  stale,
  complete
}: IndexStatusProps) {
  const files = source === 'file'
  const help = files ? (
    <div className="grid gap-1">
      <div>{t(($) => $.settings.fileIndexBenefit)}</div>
      <div className="flex gap-3">
        <strong className="shrink-0 font-semibold">{t(($) => $.common.checkForUpdates)}</strong>
        <span>{t(($) => $.settings.fileIndexCheck)}</span>
      </div>
      <div className="flex gap-3">
        <strong className="shrink-0 font-semibold">{t(($) => $.settings.updateIndex)}</strong>
        <span>{t(($) => $.settings.fileIndexUpdate)}</span>
      </div>
      <div className="mt-1 border-t border-[var(--notion-line)] pt-1.5 text-[var(--notion-text-soft)]">
        {t(($) => $.settings.fileIndexResourceNote)}
      </div>
    </div>
  ) : (
    t(($) => $.settings.webpageIndexingFetchesTheMainContentAndAddsIt)
  )
  // Stale records can overlap both groups. Keep retries exclusively in the failed row.
  const waiting = Math.max(pending, stale - failed)
  const unit = getRendererRuntime().locale === 'zh-CN' && (
    <span className="ml-1 text-[12px] text-[var(--notion-text-soft)]">
      {t(($) => $.common.items2)}
    </span>
  )
  const clock = waiting > 0 ? 'text-[var(--notion-blue)]' : 'text-[var(--notion-text-soft)]'
  const warning = 'text-[var(--notion-red)]'
  return (
    <>
      <div className="nc-workspace-heading">
        {t(($) => $.settings.indexStatus)}
        <Tooltip title={help} rootClassName={files ? 'nc-file-index-help' : undefined}>
          <button
            type="button"
            aria-label={t(($) => $.settings.indexStatus)}
            className="inline-flex cursor-help text-[var(--notion-text-faint)] hover:text-[var(--notion-text)]"
          >
            <HiOutlineQuestionMarkCircle className="h-4 w-4" aria-hidden />
          </button>
        </Tooltip>
        {onClear && (
          <Dropdown
            trigger={['click']}
            menu={{
              items: [{ key: 'clear', danger: true, label: t(($) => $.settings.indexClearAll) }],
              onClick: onClear
            }}
          >
            <button
              type="button"
              className="nc-icon-button ml-auto"
              aria-label={t(($) => $.settings.indexClearAll)}
            >
              <LuEllipsis size={18} />
            </button>
          </Dropdown>
        )}
      </div>
      <div
        className="mt-3 mb-6 grid gap-2.5 text-[14px] leading-[22px] text-[var(--notion-text)] tabular-nums"
        role="status"
      >
        {complete && !waiting && !failed ? (
          <div
            className="flex items-center gap-2"
            data-testid={
              files ? importSelectors.workspaceIndexCurrent : importSelectors.webSourceIndexCurrent
            }
          >
            <LuCircleCheck className="h-4 w-4 text-[var(--notion-green)]" aria-hidden />
            {t(($) => $.settings.indexCurrent)}
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2">
              <LuClock className={`h-4 w-4 ${clock}`} aria-hidden />
              {t(($) => $.settings.pendingIndex)}
              <div className="ml-auto shrink-0">
                <span
                  className="text-[15px] font-semibold"
                  data-testid={
                    files
                      ? importSelectors.workspacePendingIndexCount
                      : importSelectors.webSourcePendingIndexCount
                  }
                >
                  {waiting}
                </span>
                {unit}
              </div>
            </div>
            {failed > 0 && (
              <div className="flex items-center gap-2">
                <LuCircleAlert className={`h-4 w-4 ${warning}`} aria-hidden />
                {t(($) => $.settings.failedToRetry)}
                <div className="ml-auto shrink-0">
                  <span
                    className={`text-[15px] font-semibold ${warning}`}
                    data-testid={
                      files
                        ? importSelectors.workspaceFailedIndexCount
                        : importSelectors.webSourceFailedIndexCount
                    }
                  >
                    {failed}
                  </span>
                  {unit}
                </div>
              </div>
            )}
          </>
        )}
      </div>
    </>
  )
}
