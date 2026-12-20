import { currentAiLog } from '../../../../logging/AiPerformanceLog'
import { buildReviewHistory } from './reviewHistory'
import { z } from 'zod/v4'
import type { ChatMessageLogEntry } from '../../../../../../shared/types'
import { isLlmOutputError } from '../../../errors'
import type { AiRunContext } from '../../../types'
import { isCancelledError } from '../../../utils/runFailure'
import {
  buildTerminalReviewPrompt,
  type TerminalReviewPromptCommand
} from '../../prompts/terminalReview'
import { getTerminalStartDirectory } from '../../tools/terminal/workingDirectory'

export type TerminalReviewCandidate = TerminalReviewPromptCommand

export type TerminalReviewDecision = {
  commandId: string
  decision: 'auto_approve' | 'needs_human_review' | 'reject'
  reason: string
}

export type TerminalReviewResult = {
  decisions: TerminalReviewDecision[]
}

export const buildTerminalReviewStartedAnnotation = (input: {
  reviewId: string
  commands: readonly TerminalReviewCandidate[]
}): ChatMessageLogEntry => ({
  kind: 'annotation',
  eventType: 'terminal_review_started',
  payload: {
    reviewId: input.reviewId,
    commandIds: input.commands.map((command) => command.commandId)
  }
})

const MAX_OUTPUT_RETRIES = 1

const reviewSchema = z
  .object({
    decisions: z.array(
      z
        .object({
          commandId: z.string().min(1),
          decision: z.enum(['auto_approve', 'needs_human_review', 'reject']),
          reason: z.string().trim().min(1)
        })
        .strict()
    )
  })
  .strict()

const humanFallback = (commands: readonly TerminalReviewCandidate[]): TerminalReviewResult => ({
  decisions: commands.map((command) => ({
    commandId: command.commandId,
    decision: 'needs_human_review',
    reason: 'AI 审核未能提供有效判定，转人工审核。'
  }))
})

const matchDecisions = (
  commands: readonly TerminalReviewCandidate[],
  decisions: readonly TerminalReviewDecision[]
): TerminalReviewDecision[] | undefined => {
  const commandIds = new Set(commands.map((command) => command.commandId))
  if (commandIds.size !== commands.length || decisions.length !== commandIds.size) return undefined

  const byId = new Map<string, TerminalReviewDecision>()
  for (const decision of decisions) {
    if (!commandIds.has(decision.commandId) || byId.has(decision.commandId)) return undefined
    byId.set(decision.commandId, decision)
  }
  if (byId.size !== commandIds.size) return undefined
  const ordered: TerminalReviewDecision[] = []
  for (const command of commands) {
    const decision = byId.get(command.commandId)
    if (!decision) return undefined
    ordered.push(decision)
  }
  return ordered
}

export const reviewTerminalCommands = async (input: {
  ctx: AiRunContext
  taskId: string
  userInput: string
  commands: TerminalReviewCandidate[]
  pendingIds?: Set<string>
}): Promise<TerminalReviewResult> => {
  if (input.commands.length === 0) return { decisions: [] }

  const start = Date.now()
  let attempts = 0
  const { history, stats, currentSource } = buildReviewHistory(
    await input.ctx.loadMessageLog(),
    input.pendingIds ?? new Set(input.commands.map((c) => c.commandId)),
    input.ctx.userMessageId
  )
  const done = (result: TerminalReviewResult) => {
    const count = (decision: TerminalReviewDecision['decision']) =>
      result.decisions.filter((d) => d.decision === decision).length
    currentAiLog()?.approval('ai', Date.now() - start, {
      ...stats,
      attempts,
      approved: count('auto_approve'),
      rejected: count('reject'),
      manual: count('needs_human_review')
    })
    return result
  }
  for (let retryIndex = 0; retryIndex <= MAX_OUTPUT_RETRIES; retryIndex += 1) {
    const prompt = buildTerminalReviewPrompt({
      userRequest: input.userInput,
      taskSource: input.ctx.isSubagent
        ? '子任务'
        : currentSource === 'question_reply'
          ? undefined
          : currentSource,
      history,
      historyIncomplete: !!(stats.omitted || stats.shortened),
      platform: input.ctx.platform,
      workspaceRoots: input.ctx.workspaceRoots,
      terminalStartDirectory: getTerminalStartDirectory(),
      commands: input.commands,
      retryHint: retryIndex > 0
    })
    try {
      attempts++
      const response = await input.ctx.chatStructured({
        caller: 'human.terminal_review',
        taskId: input.taskId,
        system: prompt.system,
        user: prompt.user,
        schema: reviewSchema,
        schemaName: 'terminal_review',
        temperature: 0,
        streamingMode: 'force_non_stream',
        retryOutputErrors: false
      })
      const decisions = matchDecisions(input.commands, response.output.decisions)
      if (decisions) return done({ decisions })
    } catch (error) {
      if (isCancelledError(error)) throw error
      input.ctx.checkCancelled()
      if (!isLlmOutputError(error)) {
        return done(humanFallback(input.commands))
      }
    }
  }

  return done(humanFallback(input.commands))
}

export const buildTerminalReviewAnnotation = (input: {
  reviewId: string
  result: TerminalReviewResult
}): ChatMessageLogEntry => ({
  kind: 'annotation',
  eventType: 'terminal_review_resolved',
  payload: {
    reviewId: input.reviewId,
    decisions: input.result.decisions
  }
})
