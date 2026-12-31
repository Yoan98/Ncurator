import { useState } from 'react'
import { Tooltip } from 'antd'
import ActivityIcon from './ActivityIcon'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { presentRunFailureText } from '../../../../shared/llmFailureText'
import { t } from '../../i18n'
import { workbenchSelectors } from '../../testing/selectors'
import { SubagentAvatar } from './PartnerAvatar'
import type { ActivityRow } from './assistantTimeline'
import { getSubagentAvatar } from './utils'
import { taskAvatarSeed } from './subagentPresentation'

type TaskRow = Exclude<ActivityRow, { kind: 'tool' }>

export default function TaskProcessRow({
  row,
  tasksById,
  onOpenTask
}: {
  row: TaskRow
  tasksById?: ReadonlyMap<string, BackgroundTask>
  onOpenTask?: (id: string) => void
}) {
  const [tooltipOpen, setTooltipOpen] = useState(false)
  const child = row.kind === 'child' ? row.child : undefined
  const receipt = row.kind === 'receipt' ? row.message : undefined
  const id = child?.childRunId || receipt?.inputTaskId
  const task = id ? tasksById?.get(id) : undefined
  const terminal = task?.kind === 'terminal'
  const label = terminal
    ? task.messages[0]?.text.trim().replace(/\s+/gu, ' ') ||
      t(($) => $.workbench.backgroundTasks.terminal)
    : child?.name || task?.name
  const status =
    receipt?.inputSource === 'termination'
      ? 'cancelled'
      : (task?.status ?? (child?.status === 'blocked' ? 'failed' : child?.status))
  const state = !status
    ? t(($) => $.workbench.backgroundTasks.detailsUnavailable)
    : t(($) => $.workbench.backgroundTasks[status])
  const result =
    status === 'failed'
      ? task?.messages.findLast((entry) => entry.kind === 'result')?.text || child?.result
      : undefined
  const reason =
    status === 'failed'
      ? presentRunFailureText(result) || t(($) => $.common.unknownError)
      : undefined
  const seed = taskAvatarSeed(row, tasksById)
  const content = (
    <>
      {terminal ? (
        <ActivityIcon iconKind="terminal" />
      ) : (
        seed && (
          <SubagentAvatar
            {...getSubagentAvatar(seed)}
            size={16}
            waiting={status === 'waiting_approval'}
            completed={status === 'completed'}
            running={!!child && status === 'running'}
          />
        )
      )}
      {label && (
        <span
          className={
            terminal ? 'nc-activity-label truncate' : 'nc-activity-label nc-activity-name truncate'
          }
        >
          {label}
        </span>
      )}
      {!label && <span>{state}</span>}
    </>
  )
  const open =
    task && onOpenTask
      ? () => {
          setTooltipOpen(false)
          onOpenTask(task.id)
        }
      : undefined
  return (
    <span
      className="block min-w-0 max-w-full"
      data-message-id={receipt?.id}
      data-testid={receipt && workbenchSelectors.taskReceipt}
      data-task-id={receipt?.inputTaskId}
      data-status={status}
    >
      <Tooltip
        trigger={['hover', 'focus']}
        open={tooltipOpen}
        onOpenChange={setTooltipOpen}
        title={
          <div
            data-testid="task-process-tooltip"
            className="max-h-[50vh] overflow-y-auto [overflow-wrap:anywhere]"
          >
            {terminal
              ? t(($) => $.workbench.backgroundTasks.manuallyTerminated)
              : [label, state].filter(Boolean).join(' · ')}
            {reason && (
              <div>
                {child?.failurePhase === 'startup'
                  ? t(($) => $.workbench.startupFailed, { value1: reason })
                  : reason}
              </div>
            )}
          </div>
        }
      >
        <button
          type="button"
          data-testid={child && 'subagent-task'}
          data-child-run-id={child?.childRunId}
          data-agent-id={child?.agentId}
          data-status={status}
          aria-disabled={!open}
          aria-label={[open && t(($) => $.workbench.backgroundTasks.viewDetails), label, state]
            .filter(Boolean)
            .join(' · ')}
          className={'nc-activity-line ' + (open ? 'nc-activity-link' : 'cursor-default')}
          onClick={open}
        >
          {content}
        </button>
      </Tooltip>
    </span>
  )
}
