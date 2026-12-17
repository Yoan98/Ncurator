import { answerCompletionTimeLabel, localizeSystemText } from '../../i18n/systemText'
import { t } from '../../i18n'
import { App, Tooltip } from 'antd'
import React, { useEffect, useMemo, useState } from 'react'
import AssistantActivity, { type TaskActions } from './AssistantActivity'
import { buildAssistantTimeline } from './assistantTimeline'
import { HiChevronDown, HiChevronRight, HiOutlineSquare2Stack } from 'react-icons/hi2'
import ActivityIcon from './ActivityIcon'
import type { ChatMessage } from '../../../../shared/types'
import MarkdownRenderer from '../MarkdownRenderer'
import type {
  AssistantProcessGroup,
  AssistantProcessThought,
  AssistantRichTextSegment,
  AssistantTurnViewModel
} from './types'
import type { OpenableMarkdownReference } from '../markdownReference'
import { workbenchSelectors } from '../../testing/selectors'
import { getAssistantAnswerMarkdown, getProcessText } from './utils'
import {
  isAssistantRunAlive,
  resolveAssistantLiveTailOwner
} from '../../../../shared/assistantProcessLiveness'
import type { ImageLightboxImage } from './ImageLightbox'

type AssistantTurnCardProps = TaskActions & {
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
    inputs?: ChatMessage[]
    renderInput: (item: ChatMessage) => React.ReactNode
  }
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
}> = ({ group, active }) => {
  const isRunning = active && group.status === 'running'
  const groupText = getProcessText(group)
  if (group.kind === 'retry') {
    const failed = group.status === 'failed' || group.status === 'partial_failed'
    const reasons = group.items
      .map(getProcessText)
      .filter((parts) => parts.some((p) => p.text.trim()))
    const title = (
      <span className="nc-retry-label">
        {groupText[0]?.text}
        {isRunning && (
          <span className="nc-retry-dots" aria-hidden>
            <i />
            <i />
            <i />
          </span>
        )}
        <span className="nc-retry-count">{groupText[1]?.text}</span>
      </span>
    )
    const testId = `${workbenchSelectors.assistantProcessItemPrefix}-${group.id}`
    if (!reasons.length)
      return (
        <div className="nc-retry" data-failed={failed} data-testid={testId}>
          {title}
        </div>
      )
    return (
      <details className="nc-retry" data-failed={failed} data-testid={testId} open={failed}>
        <summary>
          {title}
          <HiChevronRight aria-hidden className="nc-retry-arrow" />
        </summary>
        {reasons.map((parts, index) => (
          <div key={index}>{renderSegments(parts)}</div>
        ))}
      </details>
    )
  }
  const shouldShowIcon = group.kind === 'compaction'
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
        <span className="inline-flex min-w-0 max-w-full items-center gap-1 text-[14px] leading-7 text-[var(--notion-text)]">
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
            <div key={item.id}>{renderSegments(getProcessText(item))}</div>
          ))}
        </div>
      ) : null}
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
  const timeline = useMemo(
    () =>
      buildAssistantTimeline({
        thoughts: processThoughts,
        groups: turn?.processGroups ?? [],
        waitingApproval: Boolean(turn?.waitingApproval),
        waitingInteraction: Boolean(turn?.waitingInteraction),
        inserts: process?.inputs,
        pending: turn?.pendingApprovalItems,
        tasksById,
        messageId
      }),
    [
      messageId,
      turn?.processGroups,
      processThoughts,
      process?.inputs,
      turn?.pendingApprovalItems,
      tasksById,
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
  /** 整轮只有这一处存活信号：文字尾部黑球 / 最新工具图标 / 冷启动占位球。 */
  const liveTailOwner = resolveAssistantLiveTailOwner({
    runAlive,
    hasFinalAnswer,
    hasStreamingThought,
    lastEntry: lastEntry
      ? {
          kind: lastEntry.kind,
          selfAnimated: lastEntry.kind === 'group' && lastEntry.group.status === 'running'
        }
      : undefined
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
      data-continues-activity={
        (process && !showHeader && visibleTimeline[0]?.kind === 'activity') || undefined
      }
      data-ends-activity={
        (process &&
          visibleTimeline.at(-1)?.kind === 'activity' &&
          !hasFinalAnswer &&
          !hasStreamingThought &&
          !fileChanges &&
          turn.status !== 'failed') ||
        undefined
      }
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
                    return (
                      <React.Fragment key={entry.id}>
                        {process?.renderInput(entry.message)}
                      </React.Fragment>
                    )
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
                      <AssistantActivity
                        key={entry.id}
                        entry={entry}
                        tasksById={tasksById}
                        terminalTasks={terminalTasks}
                        onOpenTask={onOpenTask}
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
