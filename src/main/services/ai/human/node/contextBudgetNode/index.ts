import { estimateToolTokens } from '../../toolBudget'
import { appendTerminalSessions } from '../../memory/terminalSessions'
import { refreshSystemContext } from '../../systemContext'
import { ensureWorkspaceInstructionsMessage } from '../../workspaceInstructionContext'
import { randomUUID } from 'node:crypto'
import type { BrainContextBudgetSnapshot } from '../../../../../../shared/types'
import type { AiRunContext } from '../../../types'
import { resolveEffectiveContextWindowTokens } from '../../constants'
import type { HumanRuntimeCache, HumanState } from '../../types'
import { hasCompressibleCompactionHistory } from '../../memory/compaction'
import { estimateMessagesForContext } from '../../memory/multimodal'
import { buildUserLogContent, currentBrainUserInput } from '../../prompts/brain'
import { isCurrentBrainUserMessage } from '../utils/messageTail'
import { LlmInputTooLongError } from '../../../errors'
import { snapshotToolPreferences } from '../../toolsets'

const buildBudgetSnapshot = (input: {
  cache: HumanRuntimeCache
  contextWindowTokens: number
  hasCompressibleHistory: boolean
  currentMessageTokenEstimate: number
}): BrainContextBudgetSnapshot => {
  if (input.cache.postCompactionNeedsFreshBrainUsage) {
    return {
      evaluationId: randomUUID(),
      basis: 'post_compaction' as const,
      budgetTokens: input.currentMessageTokenEstimate,
      contextWindowTokens: input.contextWindowTokens,
      hasCompressibleHistory: input.hasCompressibleHistory,
      usageAvailable: true
    }
  }

  const lastBrainInputTokens = input.cache.lastBrainInputTokens
  if (lastBrainInputTokens === undefined) {
    const basis: BrainContextBudgetSnapshot['basis'] = input.cache.lastBrainUsageUnavailable
      ? 'usage_unavailable'
      : 'initial'
    return {
      evaluationId: randomUUID(),
      basis,
      budgetTokens: input.currentMessageTokenEstimate,
      contextWindowTokens: input.contextWindowTokens,
      hasCompressibleHistory: input.hasCompressibleHistory,
      usageAvailable: true
    }
  }

  const deltaTokenEstimate = Math.max(
    0,
    input.currentMessageTokenEstimate - (input.cache.lastBrainMessageTokenEstimate || 0)
  )
  return {
    evaluationId: randomUUID(),
    basis: 'usage_plus_delta' as const,
    budgetTokens: lastBrainInputTokens + deltaTokenEstimate,
    contextWindowTokens: input.contextWindowTokens,
    hasCompressibleHistory: input.hasCompressibleHistory,
    usageAvailable: true,
    lastBrainInputTokens,
    deltaTokenEstimate
  }
}

export const createContextBudgetNode = (input: { ctx: AiRunContext; cache: HumanRuntimeCache }) => {
  return async (state: HumanState): Promise<HumanState> => {
    input.ctx.checkCancelled()
    const ctx = snapshotToolPreferences(input.ctx)
    state = await refreshSystemContext({ ...input, ctx, state })
    await ensureWorkspaceInstructionsMessage({ ctx: input.ctx, cache: input.cache })
    input.cache.currentState = state

    const contextWindowTokens = resolveEffectiveContextWindowTokens(
      input.ctx.humanRuntimeOverrides?.modelContextWindowTokens
    )
    const messages = input.cache.messages || []
    const currentUser = messages.find(isCurrentBrainUserMessage)
    if (currentUser && estimateMessagesForContext([currentUser]) > contextWindowTokens) {
      throw new LlmInputTooLongError()
    }

    if (!input.cache.currentUserLogAppended) {
      const built = buildUserLogContent(
        currentBrainUserInput({ state, ctx: input.ctx }),
        typeof currentUser?.content === 'string' && currentUser.content
          ? currentUser.content
          : undefined
      )
      if (!built.content.trim()) {
        throw new Error('当前 build user 文本为空，无法写入消息日志。')
      }
      await input.ctx.appendMessageLog([
        {
          kind: 'user',
          messageId: input.ctx.userMessageId,
          ...built,
          input: state.task.userInput,
          context: {
            selectedReferences: input.ctx.referenceScope.selectedReferences,
            attachments: input.ctx.referenceScope.attachments,
            contentNodes: input.ctx.contentNodes
          }
        }
      ])
      input.cache.currentUserLogAppended = true
    }

    await input.ctx.waitForPendingUserMessageSubmissions()
    input.ctx.checkCancelled()

    if (input.ctx.hasPendingUserMessages()) {
      return {
        ...state,
        execution: {
          ...state.execution,
          stage: 'context_budget',
          status: 'yielded'
        }
      }
    }

    await appendTerminalSessions(input.ctx, input.cache)
    const currentMessageTokenEstimate =
      estimateMessagesForContext(messages) +
      estimateToolTokens(ctx, state.toolsets.loadedToolsetIds)
    const records = await input.ctx.loadMessageLog('budget')
    const hasCompressibleHistory = hasCompressibleCompactionHistory(records)
    const contextBudgetSnapshot = buildBudgetSnapshot({
      cache: input.cache,
      contextWindowTokens,
      hasCompressibleHistory,
      currentMessageTokenEstimate
    })
    const shouldCompact =
      contextBudgetSnapshot.usageAvailable &&
      contextBudgetSnapshot.budgetTokens > contextWindowTokens &&
      hasCompressibleHistory
    const createdAt = Date.now()
    const decision = shouldCompact ? 'compact' : 'continue'
    input.ctx.recordContextBudget?.(contextBudgetSnapshot)
    input.ctx.sendEvent({
      type: 'context_budget_evaluated',
      runId: input.ctx.runId,
      taskId: state.task.taskId,
      stage: 'human_brain',
      decision,
      snapshot: contextBudgetSnapshot,
      createdAt
    })

    return {
      ...state,
      execution: {
        ...state.execution,
        stage: shouldCompact ? 'context_compaction' : 'brain',
        contextBudget: contextBudgetSnapshot
      }
    }
  }
}
