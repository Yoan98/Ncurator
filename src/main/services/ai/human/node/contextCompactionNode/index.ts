import { ensureWorkspaceInstructionsMessage } from '../../workspaceInstructionContext'
import { estimateToolTokens } from '../../toolBudget'
import { currentAiLog } from '../../../../logging/AiPerformanceLog'
import { randomUUID } from 'node:crypto'
import { SystemMessage } from '@langchain/core/messages'
import type { ChatMessageLogEntry, ContextCompactionCut } from '../../../../../../shared/types'
import type { AiRunContext } from '../../../types'
import { resolveRetainedUserTokens, resolveEffectiveContextWindowTokens } from '../../constants'
import { COMPACTION_SYSTEM_PROMPT } from '../../prompts/compaction'
import { buildBrainSystemPrompt } from '../../prompts/brain'
import type { HumanRuntimeCache, HumanState } from '../../types'
import { estimateTextTokens } from '../../utils/tokenEstimate'
import { emitCompactionCompleted, emitCompactionStarted } from '../../../events/processEvents'
import { projectBrainMessagesFromLog } from '../../memory/brainMessageProjection'
import { planCompaction, retainToolsets } from '../../memory/compaction'
import { estimateMessagesForContext } from '../../memory/multimodal'
import { renderMessagesForCompaction } from '../utils/messageTail'
import { providerFailure } from '../../../providerFailure'

const returnToContextBudget = (state: HumanState): HumanState => ({
  ...state,
  execution: {
    ...state.execution,
    stage: 'context_budget'
  }
})

export const createContextCompactionNode = (input: {
  ctx: AiRunContext
  cache: HumanRuntimeCache
}) => {
  return async (state: HumanState): Promise<HumanState> => {
    input.ctx.checkCancelled()
    input.cache.currentState = state

    const retainTokens = resolveRetainedUserTokens(
      resolveEffectiveContextWindowTokens(input.ctx.humanRuntimeOverrides?.modelContextWindowTokens)
    )
    const currentRecords = await input.ctx.loadMessageLog('budget')
    input.ctx.checkCancelled()
    const plan = planCompaction(currentRecords, retainTokens)
    if (!plan) return returnToContextBudget(state)
    const { throughSeq, entries, retainedUserMessages } = plan
    const startedAt = Date.now()
    const budgetTokensBefore = state.execution.contextBudget?.budgetTokens || 0
    const cut: ContextCompactionCut = {
      throughSeq,
      historyFloorSeq: plan.historyFloorSeq,
      historyFloorKind: plan.previous ? 'compaction' : 'none',
      retainedUserCount: retainedUserMessages.length,
      pendingInputCount: plan.pendingInputCount
    }
    emitCompactionStarted({
      sendEvent: input.ctx.sendEvent,
      runId: input.ctx.runId
    })
    input.ctx.sendEvent({
      type: 'context_compaction_started',
      runId: input.ctx.runId,
      taskId: state.task.taskId,
      targetMessageCount: entries.length,
      budgetTokensBefore,
      thresholdTokens: state.execution.contextBudget?.contextWindowTokens || 0,
      createdAt: Date.now(),
      stage: 'human_brain',
      ...cut
    })

    const historyText = renderMessagesForCompaction(entries, plan.previous)
    const sourceHistoryTokenEstimate = estimateTextTokens(historyText)
    const summary = (
      await input.ctx.chatText({
        caller: 'human.context_compaction',
        taskId: state.task.taskId,
        system: COMPACTION_SYSTEM_PROMPT,
        user: historyText,
        schemaName: 'human_history_compaction',
        temperature: 0.1,
        signal: input.ctx.abortSignal
      })
    ).trim()
    input.ctx.checkCancelled()
    if (!summary) throw providerFailure('invalid_output')
    const tokenEstimateAfter = estimateTextTokens(summary)
    const compactBlockId = randomUUID()
    const checkpointEntry: ChatMessageLogEntry = {
      kind: 'annotation',
      eventType: 'compaction_checkpoint',
      payload: {
        compactBlockId,
        throughSeq,
        sourceMessageCount: entries.length,
        retainedUserMessages,
        summary
      }
    }
    const previous = state.toolsets.loadedToolsetIds
    const loadedToolsetIds = retainToolsets(input.ctx, previous, entries)
    const updates: ChatMessageLogEntry[] = [checkpointEntry]
    if (loadedToolsetIds.length !== previous.length) {
      updates.push({
        kind: 'annotation',
        eventType: 'toolset_state_updated',
        payload: { loadedToolsetIds }
      })
    }
    await input.ctx.appendMessageLog(updates)
    for (const id of previous)
      if (!loadedToolsetIds.includes(id)) delete input.cache.toolsetTools[id]
    state = { ...state, toolsets: { ...state.toolsets, loadedToolsetIds } }
    input.cache.currentState = state

    input.cache.lastBrainInputTokens = undefined
    input.cache.lastBrainMessageTokenEstimate = undefined
    input.cache.postCompactionNeedsFreshBrainUsage = true
    input.cache.lastBrainUsageUnavailable = false

    const projectedRecords = await input.ctx.loadMessageLog('budget')
    const projection = projectBrainMessagesFromLog({
      records: projectedRecords,
      ctx: input.ctx,
      state,
      appendCurrentUser: false
    })
    input.cache.messages = [
      new SystemMessage(buildBrainSystemPrompt({ ctx: input.ctx })),
      ...projection.messages
    ]
    input.cache.conversationProjection = undefined
    input.cache.currentUserMessageIndex = projection.currentUserMessageIndex + 1
    input.cache.currentUserLogAppended = true

    // The checkpoint is already persisted. Make its new budget visible before the
    // completion event, even when the next budget evaluation is interrupted.
    await ensureWorkspaceInstructionsMessage(input)
    const previousBudget = state.execution.contextBudget
    const budgetAfter =
      estimateMessagesForContext(input.cache.messages) +
      estimateToolTokens(input.ctx, loadedToolsetIds)
    currentAiLog()?.compaction(budgetTokensBefore, budgetAfter, Date.now() - startedAt)
    if (input.ctx.recordContextBudget && previousBudget) {
      input.ctx.recordContextBudget({
        evaluationId: compactBlockId,
        basis: 'post_compaction',
        budgetTokens: budgetAfter,
        contextWindowTokens: previousBudget.contextWindowTokens,
        hasCompressibleHistory: false,
        usageAvailable: true
      })
    }

    emitCompactionCompleted({
      sendEvent: input.ctx.sendEvent,
      runId: input.ctx.runId
    })
    input.ctx.sendEvent({
      type: 'context_compaction_completed',
      runId: input.ctx.runId,
      taskId: state.task.taskId,
      compactBlockId,
      sourceMessageCount: entries.length,
      tokenEstimateBefore: budgetTokensBefore,
      sourceHistoryTokenEstimate,
      tokenEstimateAfter,
      summaryPreview: summary,
      completedAt: Date.now(),
      stage: 'human_brain',
      ...cut
    })

    return returnToContextBudget(state)
  }
}
