import { isLogInput } from '../../../../shared/workbench/backgroundTasks'
import type { AssistantTurnViewModel } from './types'
import { t } from '../../i18n'
import type { ProcessSnapshot, RemoteStep } from '../../../../shared/remoteControl'
import { projectProcessGroups, projectApprovalReviews } from './messageLogProjection'
import { buildAssistantTimeline } from './assistantTimeline'
import { activityHeader, getActivityItemText } from './activitySummary'
import { detailIcon } from './activityGroup'
import { getProcessText, resolveQuestionInteraction } from './utils'
import { reviewsForCall } from '../../../../shared/workbench/approvalReview'

type Lookup = (runId: string, messageId: string) => AssistantTurnViewModel | undefined
let lookup: Lookup | undefined

// Only the live turn includes transient events such as a retry countdown.
export function bindRemoteTurns(read: Lookup): () => void {
  lookup = read
  return () => {
    if (lookup === read) lookup = undefined
  }
}

// Main joins read calls to their approved resources. Never forward tool args, raw results or the log.
export function projectRemoteProcess({
  run,
  messageLogRecords = []
}: ProcessSnapshot): RemoteStep[] {
  const running = ['running', 'waiting_approval', 'waiting_human'].includes(run.status)
  const turn = running ? lookup?.(run.id, run.assistantMessageId) : undefined
  const live =
    turn?.runId === run.id && !turn.runFinished && turn.processGroups.length ? turn : undefined
  const projection =
    live ??
    projectProcessGroups({ runId: run.id, records: messageLogRecords, runFinished: !running })
  const reviews = live?.approvalReviews ?? projectApprovalReviews({ records: messageLogRecords })
  const timeline = buildAssistantTimeline({
    messageId: run.assistantMessageId,
    inserts: messageLogRecords.flatMap(({ entry, partnerId }) => {
      if (
        !isLogInput(entry) ||
        !entry.messageId ||
        entry.context.processAnchor?.runId !== run.id
      )
        return []
      return [
        {
          id: entry.messageId,
          role: 'user' as const,
          inputSource: entry.context.source,
          partner_id: partnerId,
          content: '',
          timestamp: entry.context.processAnchor.at
        }
      ]
    }),
    groups: projection.processGroups,
    thoughts: projection.processThoughts,
    pending: run.pendingApproval?.items,
    waitingApproval: run.status === 'waiting_approval',
    waitingInteraction: run.status === 'waiting_human'
  })
  const rows: RemoteStep[] = []
  for (const event of timeline) {
    const id = event.id
    if (event.kind === 'decision') {
      rows.push({ id, at: event.createdAt, kind: 'text', state: 'done', title: event.thought.text })
    } else if (event.kind === 'group') {
      const title = getProcessText(event.group)
        .map((p) => p.text)
        .join('')
      if (title)
        rows.push({
          id,
          at: event.createdAt,
          kind: 'status',
          ...(event.group.kind === 'retry' && {
            retry: true,
            detail: event.group.items
              .map((item) =>
                getProcessText(item)
                  .map((p) => p.text)
                  .join('')
              )
              .filter(Boolean)
              .join('\n')
          }),
          state: event.group.status,
          title,
          glyph: event.group.iconKind
        })
    } else if (event.kind === 'activity') {
      const active = running && event === timeline.at(-1) && !run.partialAnswer
      const header = activityHeader(event, undefined, reviews, active)
      const entries: NonNullable<RemoteStep['rows']> = []
      for (const row of event.rows) {
        if (row.kind === 'child') {
          const child = row.child
          entries.push({
            id: row.id,
            child: true,
            glyph: 'people',
            title: child.name,
            state: child.status,
            detail: [child.task, child.message || child.result].filter(Boolean).join(' · ')
          })
        } else if (row.kind === 'tool') {
          const item = row.item
          const details: string[] = []
          const interaction = resolveQuestionInteraction(item)
          for (const question of interaction?.questions ?? []) {
            const answer = interaction?.answers?.find((a) => a.questionId === question.id)
            const selected =
              question.options
                ?.filter((opt) => answer?.selectedOptionIds.includes(opt.id))
                .map((opt) => opt.label) ?? []
            details.push(
              [question.question, ...selected, answer?.userText].filter(Boolean).join('\n')
            )
          }
          if (item.terminalReviewDecision)
            details.push(
              t(($) => $.activity.review) +
                ' · ' +
                {
                  auto_approve: t(($) => $.activity.passed),
                  needs_human_review: t(($) => $.activity.confirm),
                  reject: t(($) => $.activity.aiRejected)
                }[item.terminalReviewDecision]
            )
          for (const review of reviewsForCall(reviews, item.id, item.toolName)) {
            details.push(
              [
                {
                  approve: t(($) => $.workbench.allowThisOperation),
                  reject: t(($) => $.workbench.rejectThisOperation),
                  guide: t(($) => $.activity.advice)
                }[review.action],
                review.computerUse?.kind === 'application' ? review.computerUse.name : undefined,
                review.message
              ]
                .filter(Boolean)
                .join(' · ')
            )
          }
          entries.push({
            id: row.id,
            glyph: detailIcon(event.category, item),
            state: item.status,
            title: getActivityItemText(item)
              .map((part) => part.text)
              .join(''),
            detail: details.filter(Boolean).join('\n') || undefined
          })
        }
      }
      rows.push({
        id,
        kind: 'activity',
        title: header.text,
        glyph: header.glyph,
        state: header.animate ? 'running' : 'done',
        at: event.rows[0]?.createdAt,
        shimmer: header.shimmer,
        rows: entries
      })
    }
  }
  if (
    running &&
    run.partialAnswerRole === 'thought' &&
    run.partialAnswer &&
    rows.at(-1)?.title !== run.partialAnswer
  )
    rows.push({ id: run.id + ':partial', kind: 'text', title: run.partialAnswer, state: 'running' })
  return rows
}
