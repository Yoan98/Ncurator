import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { HiChevronRight } from 'react-icons/hi2'
import { resolveItemIconKind } from '../../../../shared/assistantExecutionSummary'
import { isActivityItemRunning } from '../../../../shared/assistantProcessLiveness'
import {
  findApprovalReviewForProcessItem,
  type AssistantApprovalReview
} from '../../../../shared/workbench/approvalReview'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { readImagePathsFromInput } from '../../../../shared/workbench/readImageThumbUtils'
import { t } from '../../i18n'
import { localizeSystemText } from '../../i18n/systemText'
import { workbenchSelectors } from '../../testing/selectors'
import type { ActivityEntry, ActivityRow } from './assistantTimeline'
import type {
  AssistantProcessGroup,
  AssistantProcessGroupItem,
  AssistantRichTextSegment
} from './types'
import { getProcessText, resolveQuestionInteraction } from './utils'
import ActivityIcon from './ActivityIcon'
import TaskProcessRow from './TaskProcessRow'
import ReadImageThumbs from './ReadImageThumbs'
import type { ImageLightboxImage } from './ImageLightbox'

export type TaskActions = {
  tasksById?: ReadonlyMap<string, BackgroundTask>
  terminalTasks?: ReadonlyMap<string, BackgroundTask>
  onOpenTask?: (id: string) => void
}

const getActivityItemText = (
  item: AssistantProcessGroup['items'][number]
): AssistantRichTextSegment[] => {
  if (item.toolName !== 'terminal_run' || !item.terminalReviewState) return getProcessText(item)
  const prefix = {
    reviewing: t(($) => $.workbench.reviewingCommand),
    ready_to_execute: t(($) => $.workbench.approvedPreparingCommand),
    waiting_approval: t(($) => $.workbench.waitingForApprovalOfCommand),
    not_executed: t(($) => $.workbench.commandDidNotRun)
  }[item.terminalReviewState]
  const commandSegments = item.runningText.slice(1)
  return [
    { text: prefix },
    ...(commandSegments.length > 0
      ? commandSegments
      : [{ text: t(($) => $.workbench.terminalCommand) }])
  ]
}

const InteractionResultView: React.FC<{
  interaction: NonNullable<AssistantProcessGroup['items'][number]['interaction']>
}> = ({ interaction }) => (
  <div className="mt-1 space-y-1 border-l border-[var(--notion-line-strong)] pl-3 text-xs text-[var(--notion-text-soft)]">
    {interaction.questions.map((question) => {
      const answer = interaction.answers?.find((item) => item.questionId === question.id)
      const labels = (question.options ?? [])
        .filter((option) => answer?.selectedOptionIds.includes(option.id))
        .map((option) => option.label)
      if (answer?.userText) labels.push(answer.userText)
      return (
        <div key={question.id}>
          <div>{question.question}</div>
          <div className="text-[var(--notion-text)]">
            {labels.join('、') || t(($) => $.workbench.notProvided)}
          </div>
        </div>
      )
    })}
  </div>
)

function ToolDetails({
  item,
  review,
  onPreviewImage
}: {
  item: AssistantProcessGroupItem
  review?: AssistantApprovalReview
  onPreviewImage?: (image: ImageLightboxImage) => void
}) {
  const interaction = resolveQuestionInteraction(item)
  const paths = item.toolName === 'read_image' ? readImagePathsFromInput(item.input) : []
  if (!interaction && !review && !item.terminalReviewDecision && !paths.length) return null
  return (
    <div className="nc-activity-extra ml-[21px] cursor-auto text-[var(--notion-text-soft)]">
      {interaction && <InteractionResultView interaction={interaction} />}
      {(review || item.terminalReviewDecision) && (
        <div
          data-testid={workbenchSelectors.assistantReviewResultRail}
          className="mt-1 space-y-1 border-l border-[var(--notion-line-strong)] pl-3 text-xs text-[var(--notion-text-soft)]"
        >
          {item.terminalReviewDecision && (
            <div data-review-actor="ai">
              {t(($) => $.workbench.aiReview)}
              {item.terminalReviewDecision === 'auto_approve'
                ? t(($) => $.workbench.approved)
                : t(($) => $.workbench.humanReviewRequired)}
            </div>
          )}
          {review && (
            <div data-review-actor="human">
              {t(($) => $.workbench.yourDecision)}
              {review.action === 'approve'
                ? t(($) => $.workbench.allowed)
                : review.action === 'reject'
                  ? t(($) => $.workbench.rejected)
                  : t(($) => $.workbench.guidanceProvided, {
                      value1: review.message ? `：${review.message}` : ''
                    })}
            </div>
          )}
        </div>
      )}
      {paths.length > 0 && <ReadImageThumbs paths={paths} onPreviewImage={onPreviewImage} />}
    </div>
  )
}

// The old face is inert. Only a new action rotates, never a status update or a remount.
function ActivityRoll({
  action,
  children
}: {
  action?: string
  children: (outgoing: boolean) => ReactNode
}) {
  const last = useRef({ action, children })
  const [outgoing, setOutgoing] = useState<ReactNode>(null)
  useLayoutEffect(() => {
    const previous = last.current
    last.current = { action, children }
    if (previous.action === action) return
    setOutgoing(
      previous.action && action && !window.matchMedia('(prefers-reduced-motion: reduce)').matches
        ? previous.children(true)
        : null
    )
  }, [action, children])
  return (
    <span className="nc-roll-viewport">
      <span
        key={action}
        className={outgoing ? 'nc-roll-cube' : undefined}
        onAnimationEnd={(event) => {
          if (event.animationName === 'nc-activity-roll') setOutgoing(null)
        }}
      >
        {outgoing && (
          <span aria-hidden inert className="nc-roll-out">
            {outgoing}
          </span>
        )}
        <span className="nc-roll-current">{children(false)}</span>
      </span>
    </span>
  )
}

type ActivityProps = TaskActions & {
  entry: ActivityEntry
  active?: boolean
  approvalReviews?: readonly AssistantApprovalReview[]
  onPreviewImage?: (image: ImageLightboxImage) => void
}

function ToolLine({
  item,
  task,
  onOpenTask,
  active
}: {
  item: AssistantProcessGroupItem
  task?: BackgroundTask
  onOpenTask?: (id: string) => void
  active?: boolean
}) {
  const text = getActivityItemText(item)
    .map((part) => (part.param ? part.text : localizeSystemText(part.text)))
    .join('')
    .trim()
  const failed =
    (item.status === 'failed' || item.status === 'partial_failed') &&
    item.terminalReviewState !== 'not_executed'
  const status =
    task && task.status !== 'running' && task.status !== 'cancelled'
      ? task.status
      : failed
        ? 'failed'
        : undefined
  const content = (
    <>
      <ActivityIcon iconKind={resolveItemIconKind(item)} active={active} />
      <span
        className={
          'nc-activity-label truncate' +
          (active && isActivityItemRunning(item) ? ' workbench-thinking-shimmer' : '')
        }
      >
        {text}
      </span>
      {status && (
        <span className="nc-activity-state">· {t(($) => $.workbench.backgroundTasks[status])}</span>
      )}
    </>
  )
  return task && onOpenTask ? (
    <button
      type="button"
      data-terminal-task-id={task.id}
      title={text}
      className="nc-activity-line nc-activity-link"
      onClick={() => onOpenTask(task.id)}
    >
      {content}
    </button>
  ) : (
    <span className="nc-activity-line" title={text}>
      {content}
    </span>
  )
}

export default function AssistantActivity({
  entry,
  active,
  approvalReviews = [],
  onPreviewImage,
  tasksById,
  terminalTasks,
  onOpenTask
}: ActivityProps) {
  const { rows, waitingApproval, waitingInteraction } = entry
  const latest = rows.at(-1)
  const item = latest?.kind === 'tool' ? latest.item : undefined
  const waiting = waitingApproval || waitingInteraction
  const reviewing = rows.filter(
    (row) => row.kind === 'tool' && row.item.terminalReviewState === 'reviewing'
  ).length
  const status = waiting
    ? t(($) => $.workbench.waitingForYourInput)
    : item?.terminalReviewState === 'reviewing'
      ? reviewing === 1
        ? t(($) => $.workbench.reviewingTerminalCommand)
        : t(($) => $.workbench.reviewingTerminalCommands, { value1: reviewing })
      : undefined
  const reviewFor = (tool: AssistantProcessGroupItem) =>
    findApprovalReviewForProcessItem({
      itemId: tool.id,
      toolName: tool.toolName,
      itemInput: tool.input,
      reviews: approvalReviews
    })
  const expandable =
    rows.length > 1 ||
    Boolean(status && latest) ||
    Boolean(
      item &&
      (item.terminalReviewDecision ||
        reviewFor(item) ||
        resolveQuestionInteraction(item) ||
        (item.toolName === 'read_image' && readImagePathsFromInput(item.input).length))
    )
  const line = (row: ActivityRow, heading = false, outgoing = false) => {
    const summary = outgoing || (heading && expandable)
    if (row.kind !== 'tool')
      return (
        <TaskProcessRow row={row} summary={summary} tasksById={tasksById} onOpenTask={onOpenTask} />
      )
    return (
      <ToolLine
        item={row.item}
        active={
          !outgoing && heading && active && row.item.terminalReviewState !== 'waiting_approval'
        }
        task={row.item.toolName === 'terminal_run' ? terminalTasks?.get(row.id) : undefined}
        onOpenTask={summary ? undefined : onOpenTask}
      />
    )
  }
  return (
    <details
      className="group/execution nc-activity text-[13px] leading-[22px]"
      data-testid={workbenchSelectors.assistantProcessItemPrefix + '-' + entry.id}
      data-approval-waiting={waitingApproval || undefined}
      data-interaction-waiting={waitingInteraction || undefined}
      data-terminal-reviewing={reviewing > 0 || undefined}
    >
      <summary
        className="nc-activity-heading"
        tabIndex={expandable ? 0 : -1}
        data-expandable={expandable || undefined}
        data-latest-item-id={latest?.id}
        data-process-item-id={!expandable ? item?.id : undefined}
        data-process-item-status={item?.status}
        data-testid={waitingApproval ? workbenchSelectors.assistantApprovalWaiting : undefined}
        onClick={expandable ? undefined : (event) => event.preventDefault()}
      >
        <ActivityRoll action={latest?.id}>
          {(outgoing) => (
            <span className="nc-activity-line">
              {status ? (
                <>
                  <ActivityIcon
                    iconKind={waiting || !item ? 'waiting' : resolveItemIconKind(item)}
                    active={!outgoing && active && !waiting}
                  />
                  <span
                    className={
                      'nc-activity-label truncate' +
                      (!outgoing && active && !waiting ? ' workbench-thinking-shimmer' : '')
                    }
                  >
                    {status}
                  </span>
                </>
              ) : (
                latest && line(latest, true, outgoing)
              )}
              {expandable && <HiChevronRight aria-hidden className="nc-activity-chevron" />}
            </span>
          )}
        </ActivityRoll>
      </summary>
      {expandable && (
        <div className="nc-activity-rows">
          {rows.map((row) => {
            if (row.kind !== 'tool') return <div key={row.id}>{line(row)}</div>
            const review = reviewFor(row.item)
            return (
              <div
                key={row.id}
                data-testid={review ? workbenchSelectors.assistantApprovalReviewedItem : undefined}
                data-process-item-id={row.id}
                data-process-item-status={row.item.status}
                data-terminal-review-state={row.item.terminalReviewState}
                data-terminal-review-decision={row.item.terminalReviewDecision}
              >
                {line(row)}
                <ToolDetails item={row.item} review={review} onPreviewImage={onPreviewImage} />
              </div>
            )
          })}
        </div>
      )}
    </details>
  )
}
