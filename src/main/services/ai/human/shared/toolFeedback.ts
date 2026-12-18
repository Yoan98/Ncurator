import type { ChatMessageLogEntry, JsonObject } from '../../../../../shared/types'
import type { AiRunContext } from '../../types'
import type { HumanRuntimeCache } from '../types'
import { appendLogEntriesToCache } from '../memory/conversationLogMessages'
import { readToolErrorMessage, resolveToolErrorMessage } from './toolError'

export type ToolFeedbackInput = {
  toolCallId: string
  toolName: string
  ok: boolean
  errorMessage?: string
  content?: string
  displayInput?: JsonObject
}

export const buildToolFeedback = (input: ToolFeedbackInput): ChatMessageLogEntry => {
  const explicitContent = readToolErrorMessage(input.content)
  const error = input.ok
    ? undefined
    : resolveToolErrorMessage(input.toolName, readToolErrorMessage(input.errorMessage) || explicitContent)
  const content = error && explicitContent && !explicitContent.includes(error)
    ? `${error}\n${explicitContent}`
    : explicitContent || error || '工具反馈成功。'
  return {
    kind: 'tool',
    toolCallId: input.toolCallId,
    toolName: input.toolName,
    ok: input.ok,
    content,
    displayInput: input.displayInput,
    error
  }
}

export const appendToolFeedback = async (input: {
  cache: HumanRuntimeCache
  ctx: AiRunContext
  toolCallId: string
  toolName: string
  ok: boolean
  errorMessage?: string
  content?: string
  displayInput?: JsonObject
  additionalTranscriptEntries?: ChatMessageLogEntry[]
}): Promise<void> => {
  const transcript = buildToolFeedback(input)
  appendLogEntriesToCache(input.cache, [transcript])
  await input.ctx.appendMessageLog([transcript, ...(input.additionalTranscriptEntries || [])])
}
