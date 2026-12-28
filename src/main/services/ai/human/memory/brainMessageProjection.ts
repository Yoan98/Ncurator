import { isLogInput } from '../../../../../shared/workbench/backgroundTasks'
import type { BaseMessage } from '@langchain/core/messages'
import type { ChatMessageLogRecord } from '../../../../../shared/types'
import type { AiRunContext } from '../../types'
import type { HumanState } from '../types'
import { buildBrainUserMessage } from '../prompts/brain'
import { createCurrentBrainUserMessage } from '../node/utils/messageTail'
import {
  checkpointMessages,
  orderMessageLogBySeq,
  repairInterruptedToolCalls,
  resolveHistoryFloor
} from './transcript'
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

export const projectBrainMessagesFromLog = (input: {
  records: ChatMessageLogRecord[]
  ctx: AiRunContext
  state: HumanState
  appendCurrentUser?: boolean
}): BrainMessagesProjection => {
  const ordered = orderMessageLogBySeq(input.records)
  const appendCurrentUser = input.appendCurrentUser !== false
  const floor = resolveHistoryFloor(ordered)
  const messages = checkpointMessages(floor.compactionCheckpoint)
  const currentUser = input.ctx.userMessageId
    ? ordered.find(
        (record) => isLogInput(record.entry) && record.entry.messageId === input.ctx.userMessageId
      )
    : undefined
  const projectedRecords = ordered.filter((record) => record.seq > floor.historyFloorSeq)

  for (const record of projectedRecords) {
    if (isLogInput(record.entry) && !record.entry.content.trim()) {
      throw new Error(`log user（seq=${record.seq}）的 content 不能为空。`)
    }
  }

  const currentIndex = appendCurrentUser && currentUser ? projectedRecords.indexOf(currentUser) : -1
  const before = currentIndex < 0 ? projectedRecords : projectedRecords.slice(0, currentIndex)
  messages.push(...messagesFromLogEntries(before.map((record) => record.entry)))
  let user: BaseMessage | undefined
  if (appendCurrentUser && (!currentUser || currentIndex >= 0)) {
    user =
      currentUser && isLogInput(currentUser.entry)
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
