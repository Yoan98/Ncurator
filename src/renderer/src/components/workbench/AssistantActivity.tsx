import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { HiChevronRight } from 'react-icons/hi2'
import { activityGroup, detailIcon, toolAction, type ActivityGroup } from './activityGroup'
import {
  getActivityItemText,
  activityHeader,
  inputTerminalTask,
  terminalCommand
} from './activitySummary'
import type { ChatMessage, ComputerUseConsent } from '../../../../shared/types'
import {
  reviewsForCall,
  type AssistantApprovalReview
} from '../../../../shared/workbench/approvalReview'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { readImagePathsFromInput } from '../../../../shared/workbench/readImageThumbUtils'
import { t } from '../../i18n'
import { localizeSystemText } from '../../i18n/systemText'
import { workbenchSelectors } from '../../testing/selectors'
import type { ActivityEntry, ActivityRow } from './assistantTimeline'
import type { AssistantProcessGroup, AssistantProcessGroupItem } from './types'
import { resolveQuestionInteraction } from './utils'
import ActivityIcon from './ActivityIcon'
import type { AvatarAppearance } from './partnerProfiles'
import { taskAvatarSeed } from './subagentPresentation'
import TaskProcessRow from './TaskProcessRow'
import ReadImageThumbs from './ReadImageThumbs'
import type { ImageLightboxImage } from './ImageLightbox'

export type TaskActions = {
  partnerAvatar?: AvatarAppearance | null
  tasksById?: ReadonlyMap<string, BackgroundTask>
  terminalTasks?: ReadonlyMap<string, BackgroundTask>
  onOpenTask?: (id: string) => void
}

export function ConversationTaskReceipt({
  message,
  tasksById,
  onOpenTask
}: { message: ChatMessage } & TaskActions) {
  const receipt: ActivityRow = {
    kind: 'receipt',
    id: message.id,
    createdAt: message.timestamp,
    message
  }
  return (
    <AssistantActivity
      entry={{
        kind: 'activity',
        id: receipt.id,
        category: activityGroup(receipt, tasksById),
        rows: [receipt]
      }}
      tasksById={tasksById}
      onOpenTask={onOpenTask}
    />
  )
}

const InteractionResultView: React.FC<{
  interaction: NonNullable<AssistantProcessGroup['items'][number]['interaction']>
}> = ({ interaction }) => (
  <div className="nc-question-history">
    {interaction.questions.map((question) => {
      const answer = interaction.answers?.find((item) => item.questionId === question.id)
      const labels = (question.options ?? [])
        .filter((option) => answer?.selectedOptionIds.includes(option.id))
        .map((option) => option.label)
      return (
        <div key={question.id}>
          <div>{question.question}</div>
          {answer && (
            <div className="nc-question-answer">
              {labels.map((label, index) => (
                <span key={index}>{label}</span>
              ))}
              {answer.userText && <p>{answer.userText}</p>}
            </div>
          )}
        </div>
      )
    })}
  </div>
)

function consentTarget(consent: ComputerUseConsent) {
  if (consent.kind === 'application') return [t(($) => $.activity.application), consent.name]
  if (consent.kind === 'systemInput')
    return [t(($) => $.activity.device), t(($) => $.activity.input)]
  return [
    t(($) => $.activity.systemTitle),
    [
      consent.accessibility && t(($) => $.workbench.computerAccessibility),
      consent.screenRecording && t(($) => $.workbench.computerRecording)
    ]
      .filter(Boolean)
      .join(' / ')
  ]
}

function ConsentTarget({ consent }: { consent: ComputerUseConsent }) {
  const [label, value] = consentTarget(consent)
  return (
    <>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </>
  )
}

function Decision({ review }: { review: AssistantApprovalReview }) {
  const consent = review.computerUse
  if (review.action === 'guide')
    return (
      <>
        <dt>{t(($) => $.activity.advice)}</dt>
        <dd>{review.message}</dd>
      </>
    )
  if (consent && review.action === 'approve') {
    if (consent.kind === 'permissions')
      return (
        <>
          <dt>{t(($) => $.activity.decision)}</dt>
          <dd>{t(($) => $.activity.requested)}</dd>
        </>
      )
    return (
      <>
        <dt>{t(($) => $.activity.scope)}</dt>
        <dd>
          {consent.kind === 'systemInput'
            ? t(($) => $.activity.connection)
            : review.remember
              ? t(($) => $.activity.always)
              : t(($) => $.activity.once)}
        </dd>
      </>
    )
  }
  return (
    <>
      <dt>{t(($) => $.activity.decision)}</dt>
      <dd>
        {consent
          ? consent.kind === 'systemInput'
            ? t(($) => $.activity.denyInput)
            : t(($) => $.activity.decline)
          : review.action === 'approve'
            ? t(($) => $.workbench.allowThisOperation)
            : t(($) => $.workbench.rejectThisOperation)}
      </dd>
    </>
  )
}

function ToolDetails({
  item,
  reviews,
  pending,
  onPreviewImage
}: {
  item: AssistantProcessGroupItem
  reviews: readonly AssistantApprovalReview[]
  pending?: ComputerUseConsent
  onPreviewImage?: (image: ImageLightboxImage) => void
}) {
  const interaction = resolveQuestionInteraction(item)
  const paths = item.toolName === 'read_image' ? readImagePathsFromInput(item.input) : []
  const hasReview = reviews.length > 0 || item.terminalReviewDecision || pending
  if (!interaction && !hasReview && !paths.length && !item.historyResult) return null
  return (
    <div className="nc-activity-extra cursor-auto text-[var(--notion-text-soft)]">
      {item.historyResult && (
        <details className="max-h-60 overflow-y-auto text-[13px]">
          <summary className="cursor-pointer truncate">
            {item.input && 'query' in item.input && typeof item.input.query === 'string'
              ? item.input.query
              : t(($) => $.activity.read_chat_history.done)}
          </summary>
          <div className="mt-1 whitespace-pre-wrap break-words">{item.historyResult}</div>
        </details>
      )}
      {interaction && <InteractionResultView interaction={interaction} />}
      {hasReview && (
        <div data-testid={workbenchSelectors.assistantReviewResultRail} className="nc-review">
          {item.terminalReviewDecision && (
            <dl data-review-actor="ai">
              <dt>{t(($) => $.activity.review)}</dt>
              <dd>
                {item.terminalReviewDecision === 'auto_approve'
                  ? t(($) => $.activity.passed)
                  : item.terminalReviewDecision === 'reject'
                    ? t(($) => $.activity.aiRejected)
                    : t(($) => $.activity.confirm)}
              </dd>
            </dl>
          )}
          {reviews.map((review, i) => (
            <dl key={i} data-review-actor="human">
              {review.computerUse && <ConsentTarget consent={review.computerUse} />}
              <Decision review={review} />
            </dl>
          ))}
          {pending && (
            <dl>
              <ConsentTarget consent={pending} />
            </dl>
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

function toolAvatarSeed(item: AssistantProcessGroupItem) {
  if (item.toolName === 'delegate_to_subagent') {
    const agents = item.input?.['agents']
    const last = Array.isArray(agents) ? agents.at(-1) : undefined
    return last &&
      typeof last === 'object' &&
      !Array.isArray(last) &&
      typeof last.agentId === 'string'
      ? last.agentId
      : item.id
  }
  if (item.toolName !== 'list_agent') return
  const seed = item.input?.['avatarSeed']
  return typeof seed === 'string' ? seed : undefined
}

function ToolLine({
  item,
  partnerAvatar,
  task,
  command,
  onOpenTask,
  category,
  denied
}: {
  item: AssistantProcessGroupItem
  partnerAvatar?: AvatarAppearance | null
  task?: BackgroundTask
  command?: string
  onOpenTask?: (id: string) => void
  category: ActivityGroup
  denied: boolean
}) {
  const launch = item.toolName === 'terminal_run' ? task : undefined
  const failed =
    !denied &&
    item.terminalReviewState !== 'not_executed' &&
    launch?.status !== 'cancelled' &&
    (item.status === 'failed' || item.status === 'partial_failed' || launch?.status === 'failed')
  const parts = getActivityItemText(item, command)
  const normal = parts
    .map((part) => (part.param ? part.text : localizeSystemText(part.text)))
    .join('')
    .trim()
  const action = toolAction(item)
  const target = parts
    .filter((p) => p.param)
    .map((p) => p.text)
    .join(' ')
    .trim()
  const text = failed
    ? [
        t(($) => $.activity[action].error),
        target || (item.toolName === 'load_toolset' ? normal : '')
      ]
        .filter(Boolean)
        .join(' ')
    : normal
  const content = (
    <>
      <ActivityIcon
        iconKind={detailIcon(category, item)}
        partnerAvatar={partnerAvatar}
        avatarSeed={toolAvatarSeed(item)}
      />
      <span className="nc-activity-label truncate">{text}</span>
    </>
  )
  return task && !task.outputUnavailable && onOpenTask ? (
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
  partnerAvatar,
  active,
  approvalReviews = [],
  onPreviewImage,
  tasksById,
  terminalTasks,
  onOpenTask
}: ActivityProps) {
  const { rows, waitingApproval, waitingInteraction } = entry
  const latest = rows.at(-1)
  const header = activityHeader(entry, tasksById, approvalReviews, Boolean(active), terminalTasks)
  const item = latest?.kind === 'tool' ? latest.item : undefined
  const avatarSeed =
    latest &&
    (latest.kind === 'tool' ? toolAvatarSeed(latest.item) : taskAvatarSeed(latest, tasksById))
  const expandable = rows.length > 0
  return (
    <details
      className="group/execution nc-activity text-[13px] leading-[22px]"
      data-testid={workbenchSelectors.assistantProcessItemPrefix + '-' + entry.id}
      data-approval-waiting={waitingApproval || undefined}
      data-interaction-waiting={waitingInteraction || undefined}
      data-terminal-reviewing={header.reviewing > 0 || undefined}
      data-activity-group={entry.category}
    >
      <summary
        className="nc-activity-heading"
        title={header.text}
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
              <ActivityIcon
                iconKind={header.glyph}
                active={!outgoing && header.animate}
                partnerAvatar={partnerAvatar}
                avatarSeed={avatarSeed}
              />
              <span
                className={
                  'nc-activity-label truncate' +
                  (header.shimmer && !outgoing ? ' workbench-thinking-shimmer' : '')
                }
              >
                {header.text}
              </span>
              {expandable && <HiChevronRight aria-hidden className="nc-activity-chevron" />}
            </span>
          )}
        </ActivityRoll>
      </summary>
      {expandable && (
        <div className="nc-activity-rows">
          {rows.map((row) => {
            if (row.kind !== 'tool')
              return (
                <div key={row.id}>
                  <TaskProcessRow row={row} tasksById={tasksById} onOpenTask={onOpenTask} />
                </div>
              )
            const reviews = reviewsForCall(approvalReviews, row.id, row.item.toolName)
            const denied = reviews.some((r) => r.computerUse && r.action !== 'approve')
            return (
              <div
                key={row.id}
                data-testid={
                  reviews.length ? workbenchSelectors.assistantApprovalReviewedItem : undefined
                }
                data-process-item-id={row.id}
                data-process-item-status={row.item.status}
                data-terminal-review-state={row.item.terminalReviewState}
                data-terminal-review-decision={row.item.terminalReviewDecision}
              >
                {(!resolveQuestionInteraction(row.item) || row.item.status === 'failed') && (
                  <ToolLine
                    partnerAvatar={partnerAvatar}
                    item={row.item}
                    category={entry.category}
                    command={terminalCommand(row.item, tasksById)}
                    denied={denied}
                    task={
                      row.item.toolName === 'terminal_run'
                        ? terminalTasks?.get(row.id)
                        : inputTerminalTask(row.item, tasksById)
                    }
                    onOpenTask={onOpenTask}
                  />
                )}
                <ToolDetails
                  item={row.item}
                  reviews={reviews}
                  pending={entry.consent && entry.pendingId === row.id ? entry.consent : undefined}
                  onPreviewImage={onPreviewImage}
                />
              </div>
            )
          })}
        </div>
      )}
    </details>
  )
}
