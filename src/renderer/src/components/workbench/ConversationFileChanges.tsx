import { useState } from 'react'
import { HiChevronDown, HiOutlineDocumentText } from 'react-icons/hi2'
import type { AiFileChangeRecord, WorkspaceSource } from '../../../../shared/types'
import { t } from '../../i18n'
import { workbenchSelectors } from '../../testing/selectors'
import ChangeCountBadges from './ChangeCountBadges'
import WorkspacePathLabel from './WorkspacePathLabel'

const MAX_VISIBLE = 3

export default function ConversationFileChanges({
  messageId,
  records,
  workspaces,
  onOpen
}: {
  messageId: string
  records: AiFileChangeRecord[]
  workspaces: WorkspaceSource[]
  onOpen: (changeId: string) => void
}) {
  const [expanded, setExpanded] = useState(false)
  const visible = expanded ? records : records.slice(0, MAX_VISIBLE)
  return (
    <div className="overflow-hidden rounded-[8px] border border-[var(--notion-line-strong)] bg-[var(--notion-page)]">
      <div className="flex items-center gap-3 border-b border-[var(--notion-line)] px-3.5 py-3">
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-[6px] bg-[var(--notion-surface)] text-[var(--notion-text-soft)]">
          <HiOutlineDocumentText className="h-4 w-4" />
        </div>
        <div className="min-w-0">
          <div className="text-[14px] font-semibold text-[var(--notion-text)]">
            {t(($) => $.workbench.changedFiles)}
          </div>
          <div className="mt-0.5 text-xs text-[var(--notion-text-soft)]">
            {t(($) => $.workbench.clickAFileToReviewItsChanges)}
          </div>
        </div>
        <div
          className="ml-auto shrink-0 text-sm font-semibold tabular-nums text-[var(--notion-text)]"
          data-testid={`${workbenchSelectors.assistantTurnApplyCountPrefix}-${messageId}`}
        >
          {records.length}
          {t(($) => $.common.items2)}
        </div>
      </div>
      <div>
        {visible.map((apply) => {
          const statusLabel =
            apply.status === 'reverted'
              ? apply.operation === 'created'
                ? t(($) => $.common.deleted)
                : t(($) => $.workbench.reverted)
              : apply.status === 'failed'
                ? t(($) => $.common.failed)
                : null
          return (
            <button
              key={apply.id}
              type="button"
              onClick={() => onOpen(apply.id)}
              data-testid={`${workbenchSelectors.assistantTurnApplyPrefix}-${apply.id}`}
              className="w-full border-b border-[var(--notion-line)] px-3.5 py-2.5 text-left transition-colors duration-200 last:border-b-0 hover:bg-[var(--notion-surface-sunken)]"
            >
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <WorkspacePathLabel
                    filePath={apply.path || apply.fileName}
                    workspaces={workspaces}
                    className="text-[13px] font-medium"
                    fileNameClassName="text-[var(--notion-text)]"
                    prefixClassName="text-[var(--notion-text-faint)]"
                    separator="/"
                  />
                </div>
                <span className="flex shrink-0 items-center gap-1 pt-0.5">
                  {apply.insertCount || apply.deleteCount ? (
                    <ChangeCountBadges
                      insertCount={apply.insertCount}
                      deleteCount={apply.deleteCount}
                    />
                  ) : null}
                  {statusLabel ? (
                    <span className="inline-flex h-5 items-center rounded-[4px] bg-[var(--notion-surface)] px-1.5 text-[11px] font-medium text-[var(--notion-text-soft)]">
                      {statusLabel}
                    </span>
                  ) : null}
                </span>
              </div>
            </button>
          )
        })}
      </div>
      {records.length > MAX_VISIBLE ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          aria-expanded={expanded}
          data-testid={`${workbenchSelectors.assistantTurnApplyCollapsePrefix}-${messageId}`}
          className="flex w-full items-center gap-1.5 border-t border-[var(--notion-line)] px-3.5 py-2 text-left text-xs font-medium text-[var(--notion-text-soft)] transition-colors duration-200 hover:bg-[var(--notion-surface-sunken)] hover:text-[var(--notion-text)]"
        >
          <HiChevronDown
            className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${
              expanded ? 'rotate-180' : ''
            }`}
          />
          {expanded
            ? t(($) => $.workbench.collapseFiles)
            : t(($) => $.preferences.moreFiles, {
                count: records.length - MAX_VISIBLE
              })}
        </button>
      ) : null}
    </div>
  )
}
