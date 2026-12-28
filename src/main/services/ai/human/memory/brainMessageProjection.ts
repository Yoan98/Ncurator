import { resolveCompactionTailTokens, resolveEffectiveContextWindowTokens } from '../constants'
import { estimateTextTokens, truncateMiddle } from '../utils/tokenEstimate'
import type { BaseMessage } from '@langchain/core/messages'
import type { ChatMessageLogRecord } from '../../../../../shared/types'
import type { AiRunContext } from '../../types'
import type { HumanState } from '../types'
import { buildBrainUserMessage } from '../prompts/brain'
import { wrapCompactionCheckpointContent } from '../prompts/compaction'
import {
  createCompactedBrainUserMessage,
  createCurrentBrainUserMessage
} from '../node/utils/messageTail'
import { orderMessageLogBySeq, repairInterruptedToolCalls, resolveHistoryFloor } from './transcript'
import { messagesFromLogEntries } from './conversationLogMessages'
import { videoFeedbackUserMessage } from './videoFeedback'

export type BrainMessagesProjection = {
  messages: BaseMessage[]
  currentUserMessageIndex: number
}

const buildCurrentUserMessage = (input: { ctx: AiRunContext; state: HumanState }): BaseMessage =>
  createCurrentBrainUserMessage(
    videoFeedbackUserMessage(
      buildBrainUserMessage({
        state: input.state,
        ctx: input.ctx
      }),
      input.ctx.contentNodes
    ).content
  )

// Keep the current run's original requests independent of repeated summary rewrites.
function foldedRequests(
  records: ChatMessageLogRecord[],
  through: number,
  ctx: AiRunContext
): string {
  let remaining = Math.min(
    20_000,
    resolveCompactionTailTokens(
      resolveEffectiveContextWindowTokens(ctx.humanRuntimeOverrides?.modelContextWindowTokens)
    )
  )
  const requests: string[] = []
  for (let i = records.length - 1; i >= 0 && remaining > 0; i--) {
    const { entry, seq, runId } = records[i]
    if (
      seq > through ||
      runId !== ctx.runId ||
      entry.kind !== 'user' ||
      entry.context.displayOnly ||
      (entry.context.source && entry.context.source !== 'question_reply')
    )
      continue
    const text = entry.input?.trim()
    if (!text) continue
    requests.push(truncateMiddle(text, remaining))
    remaining -= estimateTextTokens(text) + 1
  }
  return requests.length
    ? `

<当前任务原始要求>
${requests.reverse().join('\n')}
</当前任务原始要求>`
    : ''
}

export const projectBrainMessagesFromLog = (input: {
  records: ChatMessageLogRecord[]
  ctx: AiRunContext
  state: HumanState
  appendCurrentUser?: boolean
}): BrainMessagesProjection => {
  const ordered = orderMessageLogBySeq(input.records)
  const appendCurrentUser = input.appendCurrentUser !== false
  const messages: BaseMessage[] = []
  const floor = resolveHistoryFloor(ordered)
  const currentUser = input.ctx.userMessageId
    ? ordered.find(
        (record) =>
          record.entry.kind === 'user' && record.entry.messageId === input.ctx.userMessageId
      )
    : undefined
  const projectedRecords = ordered.filter((record) => record.seq > floor.historyFloorSeq)

  for (const record of projectedRecords) {
    if (record.entry.kind === 'user' && !record.entry.content.trim()) {
      throw new Error(`log user（seq=${record.seq}）的 content 不能为空。`)
    }
  }

  const checkpointSummary = floor.compactionCheckpoint?.summary.trim()
  if (checkpointSummary) {
    messages.push(
      createCompactedBrainUserMessage(
        wrapCompactionCheckpointContent(checkpointSummary) +
          foldedRequests(ordered, floor.historyFloorSeq, input.ctx)
      )
    )
  }
  const currentIndex = appendCurrentUser && currentUser ? projectedRecords.indexOf(currentUser) : -1
  const before = currentIndex < 0 ? projectedRecords : projectedRecords.slice(0, currentIndex)
  messages.push(...messagesFromLogEntries(before.map((record) => record.entry)))
  let user: BaseMessage | undefined
  if (appendCurrentUser && (!currentUser || currentIndex >= 0)) {
    user =
      currentUser?.entry.kind === 'user'
        ? createCurrentBrainUserMessage(
            videoFeedbackUserMessage(
              currentUser.entry.content,
              currentUser.entry.context.contentNodes
            ).content
          )
        : buildCurrentUserMessage(input)
    messages.push(user)
    if (currentIndex >= 0)
      messages.push(
        ...messagesFromLogEntries(projectedRecords.slice(currentIndex + 1).map((x) => x.entry))
      )
  }

  const repaired = repairInterruptedToolCalls(messages, ordered)
  return {
    messages: repaired,
    currentUserMessageIndex: user ? repaired.indexOf(user) : Math.max(0, repaired.length - 1)
  }
}
