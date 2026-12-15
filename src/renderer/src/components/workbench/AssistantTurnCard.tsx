import { answerCompletionTimeLabel, localizeSystemText } from '../../i18n/systemText'
import { t } from '../../i18n'
import { App, Tooltip } from 'antd'
import React, { useEffect, useMemo, useState } from 'react'
import SubagentGroupView from './SubagentGroupView'
import { presentSubagentGroups } from './subagentPresentation'
import { HiChevronDown, HiChevronRight, HiOutlineSquare2Stack } from 'react-icons/hi2'
import ActivityIcon from './ActivityIcon'
import { activityRows } from '../../../../shared/assistantExecutionSummary'
import MarkdownRenderer from '../MarkdownRenderer'
import type {
  AssistantProcessGroup,
  AssistantProcessIconKind,
  AssistantProcessThought,
  AssistantRichTextSegment,
  AssistantTurnViewModel
} from './types'
import type { OpenableMarkdownReference } from '../markdownReference'
import {
  findApprovalReviewForProcessItem,
  type AssistantApprovalReview
} from '../../../../shared/workbench/approvalReview'
import { workbenchSelectors } from '../../testing/selectors'
import {
  getAssistantAnswerMarkdown,
  resolveQuestionInteraction,
  isAssistantActivityToolGroup
} from './utils'
import {
  isAssistantRunAlive,
  resolveAssistantLiveTailOwner,
  isActivityItemRunning
} from '../../../../shared/assistantProcessLiveness'
import ReadImageThumbs from './ReadImageThumbs'
import { readImagePathsFromInput } from '../../../../shared/workbench/readImageThumbUtils'
import type { ImageLightboxImage } from './ImageLightbox'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'

type TaskActions = {
  terminalTasks?: ReadonlyMap<string, BackgroundTask>
  onOpenTask?: (taskId: string) => void
}

type AssistantTurnCardProps = TaskActions & {
  tasksById?: ReadonlyMap<string, BackgroundTask>
  messageId: string
  turn?: AssistantTurnViewModel
  isStreaming?: boolean
  compact?: boolean
  isLatestMessage?: boolean
  fileChanges?: React.ReactNode
  onOpenReference: (reference: OpenableMarkdownReference) => void
  onPreviewImage?: (image: ImageLightboxImage) => void
  process?: {
    showHeader: boolean
    retained: ReadonlySet<AssistantProcessThought>
    expanded: boolean
    startedAt: number
    finishedAt?: number
    toggle: () => void
    inputs?: Array<{ id: string; createdAt: number; node: React.ReactNode }>
  }
}

const getProcessStatusClassName = (status: AssistantProcessGroup['status']): string => {
  if (status === 'running') return 'text-[var(--notion-text)]'
  if (status === 'failed' || status === 'partial_failed') return 'text-[var(--notion-red)]'
  return 'text-[var(--notion-text)]'
}

const getGroupText = (group: AssistantProcessGroup): AssistantRichTextSegment[] => {
  if (group.status === 'completed') return group.completedText
  if (group.status === 'failed') return group.failedText
  if (group.status === 'partial_failed') return group.partialFailedText
  return group.runningText
}

const getItemText = (item: AssistantProcessGroup['items'][number]): AssistantRichTextSegment[] => {
  if (item.status === 'completed') return item.completedText
  if (item.status === 'failed') return item.failedText
  if (item.status === 'partial_failed') return item.partialFailedText
  return item.runningText
}

const getActivityItemText = (
  item: AssistantProcessGroup['items'][number]
): AssistantRichTextSegment[] => {
  if (item.toolName !== 'terminal_run' || !item.terminalReviewState) return getItemText(item)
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

const formatRunDuration = (startedAt: number, finishedAt: number): string => {
  const elapsedSeconds = Math.max(0, Math.floor((finishedAt - startedAt) / 1000))
  const minutes = Math.floor(elapsedSeconds / 60)
  const seconds = elapsedSeconds % 60
  return minutes > 0
    ? t(($) => $.workbench.mS, { value1: minutes, value2: seconds })
    : t(($) => $.workbench.s, { value1: seconds })
}

const renderSegments = (
  segments: AssistantRichTextSegment[],
  options?: { shimmer?: boolean }
): React.ReactNode => (
  <span className={options?.shimmer ? 'workbench-thinking-shimmer' : undefined}>
    {segments.map((segment, index) => {
      const textClassName = segment.emphasis ? 'text-[var(--notion-text)]' : ''
      if (!segment.iconKind) {
        return (
          <span
            key={`${segment.param ? segment.text : localizeSystemText(segment.text)}-${index}`}
            className={textClassName}
          >
            {segment.param ? segment.text : localizeSystemText(segment.text)}
          </span>
        )
      }
      return (
        <span
          key={`${segment.param ? segment.text : localizeSystemText(segment.text)}-${index}`}
          className={`inline-flex items-center gap-1 ${textClassName}`}
        >
          <ActivityIcon iconKind={segment.iconKind} />
          {segment.param ? segment.text : localizeSystemText(segment.text)}
        </span>
      )
    })}
  </span>
)

const AssistantProcessThoughtView: React.FC<{
  thought: AssistantProcessThought
  liveTail: boolean
  onOpenReference?: (reference: OpenableMarkdownReference) => void
}> = ({ thought, liveTail, onOpenReference }) => (
  <div
    className="min-w-0 px-2 py-0.5 -mx-2 text-[13.5px] leading-[22px] text-[var(--notion-text)]"
    data-testid={workbenchSelectors.assistantThoughts}
  >
    <MarkdownRenderer
      content={thought.text}
      variant="thought"
      liveTail={liveTail}
      onOpenReference={onOpenReference}
    />
  </div>
)

const AssistantProcessGroupView: React.FC<{
  group: AssistantProcessGroup
  active: boolean
  tasksById?: ReadonlyMap<string, BackgroundTask>
  onOpenTask?: (id: string) => void
}> = ({ group, active, tasksById, onOpenTask }) => {
  if (group.subagents?.length)
    return <SubagentGroupView group={group} tasksById={tasksById} onOpenTask={onOpenTask} />
  const isRunning = active && group.status === 'running'
  const groupText = getGroupText(group)
  const shouldShowIcon = group.kind === 'compaction' || group.kind === 'retry'
  return (
    <details
      className="group/process nc-activity"
      open={group.items.length === 0 ? true : undefined}
      data-testid={`${workbenchSelectors.assistantProcessItemPrefix}-${group.id}`}
    >
      <summary
        className={`flex list-none items-start rounded-[8px] outline-none [&::-webkit-details-marker]:hidden ${
          group.items.length > 0 ? 'cursor-pointer' : ''
        }`}
      >
        <span
          className={`inline-flex min-w-0 max-w-full items-center gap-1 text-[14px] leading-7 ${getProcessStatusClassName(group.status)}`}
        >
          {shouldShowIcon ? <ActivityIcon iconKind={group.iconKind} active={isRunning} /> : null}
          <span className={`min-w-0 truncate ${isRunning ? 'font-medium' : ''}`}>
            {renderSegments(groupText, { shimmer: isRunning })}
          </span>
          {group.items.length > 0 ? (
            <HiChevronRight className="h-4 w-4 shrink-0 text-[var(--notion-text-faint)] transition-transform duration-200 group-open/process:rotate-90" />
          ) : null}
        </span>
      </summary>
      {group.items.length > 0 ? (
        <div className="mt-1 space-y-0.5 pl-5 text-[13px] leading-[22px] text-[var(--notion-text)]">
          {group.items.map((item) => (
            <div
              key={item.id}
              className={
                item.status === 'failed' || item.status === 'partial_failed'
                  ? 'text-[var(--notion-red)]'
                  : undefined
              }
            >
              {renderSegments(getItemText(item))}
            </div>
          ))}
        </div>
      ) : null}
    </details>
  )
}

type AssistantTimelineEntry =
  | ProcessInputEntry
  | {
      kind: 'decision'
      id: string
      createdAt: number
      thought: AssistantProcessThought
    }
  | {
      kind: 'activity'
      id: string
      createdAt: number
      groups: AssistantProcessGroup[]
      waitingApproval?: boolean
      waitingInteraction?: boolean
    }
  | {
      kind: 'group'
      id: string
      createdAt: number
      group: AssistantProcessGroup
    }

type RawTimelineEntry =
  | ProcessInputEntry
  | {
      kind: 'decision'
      id: string
      createdAt: number
      thought: AssistantProcessThought
    }
  | {
      kind: 'group'
      id: string
      createdAt: number
      group: AssistantProcessGroup
    }

type ProcessInputEntry = {
  kind: 'input'
  id: string
  createdAt: number
  node: React.ReactNode
}

const isActivityToolGroup = isAssistantActivityToolGroup

const buildAssistantTimeline = (input: {
  thoughts: AssistantProcessThought[]
  groups: AssistantProcessGroup[]
  waitingApproval: boolean
  waitingInteraction: boolean
  messageId: string
  inserts: ProcessInputEntry[]
}): AssistantTimelineEntry[] => {
  const rawEntries: RawTimelineEntry[] = [
    ...input.thoughts.map((thought) => ({
      kind: 'decision' as const,
      id: thought.id,
      createdAt: thought.createdAt,
      thought
    })),
    ...input.groups
      .filter((group) => group.kind !== 'finalizing' && group.kind !== 'toolset_loading')
      .map((group) => ({
        kind: 'group' as const,
        id: group.id,
        createdAt: group.createdAt,
        group
      })),
    ...input.inserts
  ].sort((left, right) => left.createdAt - right.createdAt)

  const timeline: AssistantTimelineEntry[] = []
  for (const entry of rawEntries) {
    if (
      entry.kind !== 'group' ||
      entry.group.subagents?.length ||
      !isActivityToolGroup(entry.group)
    ) {
      timeline.push(entry)
      continue
    }
    const last = timeline[timeline.length - 1]
    if (last?.kind === 'activity') {
      last.groups.push(entry.group)
      continue
    }
    timeline.push({
      kind: 'activity',
      id: entry.group.id,
      createdAt: entry.createdAt,
      groups: [entry.group]
    })
  }

  if (!(input.waitingApproval || input.waitingInteraction)) return timeline

  const last = timeline[timeline.length - 1]
  if (last?.kind === 'activity') {
    last.waitingApproval = input.waitingApproval || Boolean(last.waitingApproval)
    last.waitingInteraction = input.waitingInteraction || Boolean(last.waitingInteraction)
    return timeline
  }

  timeline.push({
    kind: 'activity',
    id: `${input.messageId}:approval-wait`,
    createdAt: Date.now(),
    groups: [],
    waitingApproval: input.waitingApproval,
    waitingInteraction: input.waitingInteraction
  })
  return timeline
}

type ActivityItemProps = TaskActions & {
  item: AssistantProcessGroup['items'][number]
  icon: AssistantProcessIconKind
  heading?: boolean
  hasHistory?: boolean
  active?: boolean
  review?: AssistantApprovalReview
  onPreviewImage?: (image: ImageLightboxImage) => void
}

const AssistantActivityItemView: React.FC<ActivityItemProps> = ({
  item,
  icon,
  heading,
  hasHistory,
  active,
  review,
  onPreviewImage,
  terminalTasks,
  onOpenTask
}) => {
  const failed =
    (item.status === 'failed' || item.status === 'partial_failed') &&
    item.terminalReviewState !== 'not_executed'
  const interaction = resolveQuestionInteraction(item)
  const task = item.toolName === 'terminal_run' ? terminalTasks?.get(item.id) : undefined
  const paths = item.toolName === 'read_image' ? readImagePathsFromInput(item.input) : []
  const extra = Boolean(interaction || review || item.terminalReviewDecision || paths.length)
  const expandable = heading && (hasHistory || extra)
  const failureColor = !failed
    ? ''
    : expandable
      ? 'group-open/execution:text-[var(--notion-red)]'
      : 'text-[var(--notion-red)]'
  const parts = getActivityItemText(item)
  const text = renderSegments(parts, { shimmer: active && isActivityItemRunning(item) })
  const Row = heading ? 'summary' : 'div'
  return (
    <Row
      data-testid={review ? workbenchSelectors.assistantApprovalReviewedItem : undefined}
      data-process-item-id={item.id}
      data-process-item-status={item.status}
      data-terminal-review-state={item.terminalReviewState}
      data-terminal-review-decision={item.terminalReviewDecision}
      className={
        heading ? `nc-activity-heading ${expandable ? 'cursor-pointer' : ''}` : failureColor
      }
      onClick={heading && !expandable ? (event) => event.preventDefault() : undefined}
    >
      <span className={`flex min-w-0 items-start gap-[5px] ${active ? 'nc-activity-enter' : ''}`}>
        <span className="mt-[3px] flex shrink-0 text-[var(--notion-text-faint)]">
          <ActivityIcon iconKind={icon} active={active} />
        </span>
        <span className={`flex min-w-0 items-start gap-[2px] ${heading ? failureColor : ''}`}>
          <span
            className={
              heading
                ? 'nc-activity-label min-w-0 truncate'
                : 'min-w-0 whitespace-pre-wrap [overflow-wrap:anywhere]'
            }
            title={
              heading && !expandable
                ? parts
                    .map((part) => (part.param ? part.text : localizeSystemText(part.text)))
                    .join('')
                : undefined
            }
          >
            {task && onOpenTask ? (
              <button
                type="button"
                title={t(($) => $.workbench.backgroundTasks.output)}
                data-terminal-task-id={task.id}
                className="max-w-full rounded text-left hover:underline focus-visible:underline"
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  onOpenTask(task.id)
                }}
              >
                {text}
                {task.status === 'cancelled' && (
                  <span className="whitespace-nowrap">
                    {' '}
                    · {t(($) => $.workbench.backgroundTasks.cancelled)}
                  </span>
                )}
              </button>
            ) : (
              text
            )}
          </span>
          {expandable && <HiChevronRight aria-hidden className="nc-activity-chevron mt-1" />}
        </span>
      </span>
      {extra && (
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
      )}
    </Row>
  )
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

const AssistantActivityGroupView: React.FC<
  TaskActions & {
    groups: AssistantProcessGroup[]
    id: string
    active: boolean
    waitingApproval?: boolean
    waitingInteraction?: boolean
    approvalReviews?: readonly AssistantApprovalReview[]
    onPreviewImage?: (image: ImageLightboxImage) => void
  }
> = ({
  groups,
  id,
  active,
  waitingApproval = false,
  waitingInteraction = false,
  approvalReviews = [],
  terminalTasks,
  onOpenTask,
  onPreviewImage
}) => {
  const rows = useMemo(() => activityRows(groups), [groups])
  const latest = rows[0]
  const waiting = waitingApproval || waitingInteraction
  const reviewing = rows.filter(({ item }) => item.terminalReviewState === 'reviewing').length
  const status = waiting
    ? t(($) => $.workbench.waitingForYourInput)
    : latest?.item.terminalReviewState === 'reviewing'
      ? reviewing === 1
        ? t(($) => $.workbench.reviewingTerminalCommand)
        : t(($) => $.workbench.reviewingTerminalCommands, { value1: reviewing })
      : undefined
  const history = status ? rows : rows.slice(1)
  const renderRow = ({ item, icon }: (typeof rows)[number], heading = false) => (
    <AssistantActivityItemView
      key={item.id}
      item={item}
      icon={icon}
      heading={heading}
      hasHistory={heading && history.length > 0}
      active={heading && active && item.terminalReviewState !== 'waiting_approval'}
      terminalTasks={terminalTasks}
      onOpenTask={onOpenTask}
      onPreviewImage={onPreviewImage}
      review={findApprovalReviewForProcessItem({
        itemId: item.id,
        toolName: item.toolName,
        itemInput: item.input,
        reviews: approvalReviews
      })}
    />
  )
  return (
    <details
      className="group/execution nc-activity text-[13px] leading-[22px]"
      data-testid={`${workbenchSelectors.assistantProcessItemPrefix}-${id}`}
      data-approval-waiting={waitingApproval ? 'true' : undefined}
      data-interaction-waiting={waitingInteraction ? 'true' : undefined}
      data-terminal-reviewing={reviewing > 0 ? 'true' : undefined}
    >
      {latest && !status ? (
        renderRow(latest, true)
      ) : (
        <summary
          className={`nc-activity-heading ${latest ? 'cursor-pointer' : ''}`}
          onClick={latest ? undefined : (event) => event.preventDefault()}
          data-testid={waitingApproval ? workbenchSelectors.assistantApprovalWaiting : undefined}
        >
          <span className="flex min-w-0 items-center gap-[5px]">
            <ActivityIcon
              iconKind={
                waiting ? 'waiting' : (latest?.icon ?? groups.at(-1)?.iconKind ?? 'default')
              }
              active={active && !waiting}
            />
            <span className="min-w-0 truncate">
              {renderSegments(
                status ? [{ text: status }] : groups.length ? getGroupText(groups.at(-1)!) : [],
                { shimmer: active && !waiting }
              )}
            </span>
            {latest && <HiChevronRight aria-hidden className="nc-activity-chevron -ml-[3px]" />}
          </span>
        </summary>
      )}
      {history.length > 0 && (
        <div className="mt-1 ml-2 space-y-[3px] border-l border-[var(--notion-line)] pl-[15px] text-[var(--notion-text-soft)]">
          {history.map((row) => renderRow(row))}
        </div>
      )}
    </details>
  )
}

const AssistantTurnCard: React.FC<AssistantTurnCardProps> = ({
  messageId,
  turn,
  fileChanges,
  compact = false,
  isStreaming,
  isLatestMessage,
  onOpenReference,
  onPreviewImage,
  process,
  tasksById,
  terminalTasks,
  onOpenTask
}) => {
  const { message } = App.useApp()
  const processExpanded = compact || (process?.expanded ?? !turn?.runFinished)
  const startedAt = process?.startedAt ?? turn?.startedAt
  const finishedAt = process ? process.finishedAt : turn?.finishedAt
  const showHeader = !compact && (process?.showHeader ?? true)
  const [currentTime, setCurrentTime] = useState(() => Date.now())
  const processThoughts = useMemo(() => turn?.processThoughts || [], [turn?.processThoughts])
  const finalAnswerMarkdown = turn?.finalAnswerMarkdown || ''
  const streamingMarkdown = turn?.streamingMarkdown || ''
  const streamingRole = turn?.streamingRole || 'answer'
  const visibleAnswerMarkdown = getAssistantAnswerMarkdown(turn)
  const hasFinalAnswer = visibleAnswerMarkdown.trim().length > 0
  const hasStreamingThought = streamingRole === 'thought' && streamingMarkdown.trim().length > 0
  const processGroups = useMemo(
    () =>
      presentSubagentGroups(
        (turn?.processGroups || []).filter((group) => group.kind !== 'thinking')
      ),
    [turn?.processGroups]
  )
  const timeline = useMemo(
    () =>
      buildAssistantTimeline({
        thoughts: processThoughts,
        groups: processGroups,
        waitingApproval: Boolean(turn?.waitingApproval),
        waitingInteraction: Boolean(turn?.waitingInteraction),
        inserts: (process?.inputs || []).map((entry) => ({ ...entry, kind: 'input' })),
        messageId
      }),
    [
      messageId,
      processGroups,
      processThoughts,
      process?.inputs,
      turn?.waitingApproval,
      turn?.waitingInteraction
    ]
  )
  const lastEntry = timeline.at(-1)
  const runAlive =
    (!compact || isStreaming === true) &&
    isAssistantRunAlive({
      runFinished: turn?.runFinished,
      waitingApproval: turn?.waitingApproval,
      waitingInteraction: turn?.waitingInteraction,
      status: turn?.status
    })
  /** 底部行自带动效（运行中的重试 / 压缩 / 子任务头像）时不再补球。 */
  const lastEntrySelfAnimated = (() => {
    if (!lastEntry || lastEntry.kind !== 'group') return false
    const group = lastEntry.group
    if (group.subagents?.length) return group.subagents.some((child) => child.status === 'running')
    return group.status === 'running'
  })()
  /** 整轮只有这一处存活信号：文字尾部黑球 / 最新工具图标 / 冷启动占位球。 */
  const liveTailOwner = resolveAssistantLiveTailOwner({
    runAlive,
    hasFinalAnswer,
    hasStreamingThought,
    lastEntry: lastEntry ? { kind: lastEntry.kind, selfAnimated: lastEntrySelfAnimated } : undefined
  })
  const approvalReviews = turn?.approvalReviews || []
  const visibleTimeline = processExpanded
    ? timeline
    : timeline.filter(
        (entry) =>
          entry.kind === 'input' ||
          (entry.kind === 'decision' && process?.retained.has(entry.thought))
      )
  const showTimeline =
    visibleTimeline.length > 0 || (processExpanded && (hasStreamingThought || runAlive))

  useEffect(() => {
    if (!startedAt || finishedAt || !showHeader) return
    setCurrentTime(Date.now())
    const interval = window.setInterval(() => setCurrentTime(Date.now()), 1000)
    return () => window.clearInterval(interval)
  }, [startedAt, finishedAt, showHeader])

  if (!turn) {
    return null
  }

  return (
    <div
      className="group/assistant-turn w-full"
      data-testid={`workbench-assistant-turn-${messageId}`}
    >
      <div className="space-y-4">
        {(startedAt && showHeader) || showTimeline ? (
          <div data-testid={`${workbenchSelectors.assistantProcessPrefix}-${messageId}`}>
            {startedAt && showHeader ? (
              process ? (
                <button
                  type="button"
                  className="mb-2 flex w-full items-center justify-start gap-1.5 text-left text-[13px] leading-5 text-[var(--notion-text-faint)]"
                  aria-expanded={processExpanded}
                  aria-label={t(($) => $.workbench.activityLog, {
                    value1: processExpanded
                      ? t(($) => $.workbench.collapse)
                      : t(($) => $.workbench.expand)
                  })}
                  data-testid={`${workbenchSelectors.assistantProcessTogglePrefix}-${messageId}`}
                  onClick={process.toggle}
                >
                  <span
                    data-testid={`${workbenchSelectors.assistantRunDurationPrefix}-${messageId}`}
                  >
                    {t(($) => (finishedAt ? $.workbench.duration : $.workbench.handled))}
                    {formatRunDuration(startedAt, finishedAt ?? currentTime)}
                  </span>
                  {processExpanded ? (
                    <HiChevronDown className="h-3.5 w-3.5 shrink-0" />
                  ) : (
                    <HiChevronRight className="h-3.5 w-3.5 shrink-0" />
                  )}
                </button>
              ) : (
                <div className="mb-2 flex items-center text-[14px] leading-6 text-[var(--notion-text)]">
                  <span
                    data-testid={`${workbenchSelectors.assistantRunDurationPrefix}-${messageId}`}
                  >
                    {t(($) => $.workbench.handled)}
                    {formatRunDuration(startedAt, currentTime)}
                  </span>
                </div>
              )
            ) : null}
            {showTimeline ? (
              <div className="space-y-1.5">
                {visibleTimeline.map((entry) => {
                  if (entry.kind === 'input')
                    return <React.Fragment key={entry.id}>{entry.node}</React.Fragment>
                  if (entry.kind === 'decision') {
                    return (
                      <AssistantProcessThoughtView
                        key={entry.id}
                        thought={entry.thought}
                        liveTail={
                          liveTailOwner === 'thought' &&
                          !hasStreamingThought &&
                          entry.id === lastEntry?.id
                        }
                        onOpenReference={onOpenReference}
                      />
                    )
                  }
                  if (entry.kind === 'activity') {
                    return (
                      <AssistantActivityGroupView
                        key={entry.id}
                        id={entry.id}
                        groups={entry.groups}
                        terminalTasks={terminalTasks}
                        onOpenTask={onOpenTask}
                        waitingApproval={entry.waitingApproval}
                        waitingInteraction={entry.waitingInteraction}
                        approvalReviews={approvalReviews}
                        onPreviewImage={onPreviewImage}
                        active={entry === lastEntry && liveTailOwner === 'activity'}
                      />
                    )
                  }
                  return (
                    <AssistantProcessGroupView
                      key={entry.id}
                      group={entry.group}
                      active={
                        entry === lastEntry && runAlive && !hasFinalAnswer && !hasStreamingThought
                      }
                      tasksById={tasksById}
                      onOpenTask={onOpenTask}
                    />
                  )
                })}
                {processExpanded && streamingRole === 'thought' && streamingMarkdown.trim() ? (
                  <div className="min-w-0 px-2 py-0.5 -mx-2 text-[13.5px] leading-[22px] text-[var(--notion-text)]">
                    <MarkdownRenderer
                      content={streamingMarkdown}
                      variant="thought"
                      streaming={Boolean(isStreaming)}
                      liveTail={liveTailOwner === 'thought' && hasStreamingThought}
                      onOpenReference={onOpenReference}
                    />
                  </div>
                ) : null}
                {processExpanded && liveTailOwner === 'placeholder' ? (
                  <div
                    className="flex h-6 items-center text-[13.5px]"
                    data-testid={workbenchSelectors.assistantLiveDot}
                    aria-hidden
                  >
                    <span className="nc-live-dot" />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {hasFinalAnswer ? (
          <div
            className="min-w-0 text-[15px] leading-7 text-[var(--notion-text)]"
            data-find-chat="assistant"
            data-testid={`${workbenchSelectors.assistantFinalAnswerPrefix}-${messageId}`}
          >
            <MarkdownRenderer
              content={visibleAnswerMarkdown}
              linkAccess={turn.linkAccess}
              streaming={Boolean(isStreaming) && !finalAnswerMarkdown}
              liveTail={liveTailOwner === 'answer'}
              onOpenReference={onOpenReference}
              onOpenImage={onPreviewImage}
            />
          </div>
        ) : null}
        {turn.status === 'failed' && turn.error ? (
          <div
            className="rounded-[8px] border border-[var(--notion-red)] bg-[var(--notion-red-bg)] px-4 py-3 text-sm leading-6 text-[var(--notion-red)]"
            data-testid={`${workbenchSelectors.assistantRunFailurePrefix}-${messageId}`}
          >
            <div>
              {t(($) => $.workbench.failed2)}
              {turn.error}
            </div>
            {turn.errorDetail ? (
              <details className="mt-2">
                <summary
                  className="cursor-pointer select-none text-xs text-[var(--notion-red-text-deep)] underline-offset-2 hover:underline"
                  data-testid={`${workbenchSelectors.assistantRunFailureDetailTogglePrefix}-${messageId}`}
                >
                  {t(($) => $.workbench.viewDetails)}
                </summary>
                <pre
                  className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap break-words rounded-[6px] bg-[var(--notion-red-bg-hover)] px-3 py-2 text-xs leading-5 text-[var(--notion-red-text-deep)]"
                  data-testid={`${workbenchSelectors.assistantRunFailureDetailPrefix}-${messageId}`}
                >
                  {turn.errorDetail}
                </pre>
              </details>
            ) : null}
          </div>
        ) : null}
        {fileChanges}
        {!compact && turn.runFinished && hasFinalAnswer ? (
          <div
            className={`flex h-6 items-center gap-1 text-xs text-[var(--notion-text-faint)] ${
              isLatestMessage
                ? ''
                : 'opacity-0 group-hover/assistant-turn:opacity-100 group-has-[:focus-visible]/assistant-turn:opacity-100'
            }`}
          >
            <Tooltip title={t(($) => $.common.copy)}>
              <button
                type="button"
                aria-label={t(($) => $.workbench.copyMessage)}
                data-testid={`workbench-assistant-copy-${messageId}`}
                className="inline-flex h-6 w-6 items-center justify-center rounded-[6px] transition hover:bg-[var(--notion-surface)] hover:text-[var(--notion-text)]"
                onClick={() => {
                  void navigator.clipboard.writeText(visibleAnswerMarkdown).then(
                    () => {
                      void message.success(t(($) => $.common.copied))
                    },
                    () => {
                      void message.error(t(($) => $.workbench.couldNotCopy))
                    }
                  )
                }}
              >
                <HiOutlineSquare2Stack className="h-5 w-5 -scale-x-100" />
              </button>
            </Tooltip>
            {turn.status === 'completed' && turn.finishedAt ? (
              <time
                className="tabular-nums"
                dateTime={new Date(turn.finishedAt).toISOString()}
                data-testid={`workbench-assistant-finished-at-${messageId}`}
              >
                {answerCompletionTimeLabel(turn.finishedAt)}
              </time>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  )
}

export default React.memo(AssistantTurnCard)
