import { ensureWorkspaceInstructionsMessage } from '../../workspaceInstructionContext'
import { estimateToolTokens } from '../../toolBudget'
import { currentAiLog } from '../../../../logging/AiPerformanceLog'
import { getToolsetAccess } from '../../toolsets'
import { randomUUID } from 'node:crypto'
import { SystemMessage } from '@langchain/core/messages'
import type {
  ChatMessageLogEntry,
  ChatMessageLogRecord,
  ContextCompactionCut
} from '../../../../../../shared/types'
import type { AiRunContext } from '../../../types'
import { resolveCompactionTailTokens, resolveEffectiveContextWindowTokens } from '../../constants'
import {
  buildHistoryCompactionPrompt,
  buildTurnPrefixCompactionPrompt,
  joinSplitCompactionSummary
} from '../../prompts/compaction'
import { buildBrainSystemPrompt } from '../../prompts/brain'
import type { HumanRuntimeCache, HumanState } from '../../types'
import { estimateTextTokens } from '../../utils/tokenEstimate'
import { emitCompactionCompleted, emitCompactionStarted } from '../../../events/processEvents'
import { projectBrainMessagesFromLog } from '../../memory/brainMessageProjection'
import {
  hasCompressibleCompactionHistory,
  splitLogForCompactionTail,
  type CompactionLogSplit
} from '../../memory/compactionSplit'
import { estimateMessagesForContext } from '../../memory/multimodal'
import {
  resolveHistoryFloor,
  resolveMaxMessageLogSeq,
  type HistoryFloor
} from '../../memory/transcript'
import { renderMessagesForCompaction } from '../utils/messageTail'
import { providerFailure } from '../../../providerFailure'
import { createAiRunFailure } from '../../../utils/runFailure'

const returnToContextBudget = (state: HumanState): HumanState => ({
  ...state,
  execution: {
    ...state.execution,
    stage: 'context_budget'
  }
})

const summarize = async (input: {
  ctx: AiRunContext
  taskId: string
  historyText: string
  prefixText?: string
}): Promise<string> => {
  const request = async (prompt: { system: string; user: string }, signal?: AbortSignal) => {
    const text = await input.ctx.chatText({
      caller: 'human.context_compaction',
      taskId: input.taskId,
      ...prompt,
      schemaName: 'human_history_compaction',
      temperature: 0.1,
      signal
    })
    if (!text.trim()) throw providerFailure('invalid_output')
    return text
  }

  if (input.prefixText === undefined) {
    return request(buildHistoryCompactionPrompt({ conversationText: input.historyText }))
  }
  const prefix = buildTurnPrefixCompactionPrompt({ conversationText: input.prefixText })
  if (!input.historyText) return joinSplitCompactionSummary('', await request(prefix))

  const history = buildHistoryCompactionPrompt({ conversationText: input.historyText })
  const group = new AbortController()
  const calls = [request(history, group.signal), request(prefix, group.signal)] as const
  try {
    const [historySummary, prefixSummary] = await Promise.all(calls)
    return joinSplitCompactionSummary(historySummary, prefixSummary)
  } catch (error) {
    // Stop the sibling's request or retry wait before propagating the original failure.
    group.abort()
    await Promise.allSettled(calls)
    throw error
  }
}

const buildCompactionCut = (
  split: CompactionLogSplit,
  throughSeq: number,
  floor: HistoryFloor
): ContextCompactionCut => ({
  throughSeq,
  ...(split.firstKeptSeq === undefined ? {} : { firstKeptSeq: split.firstKeptSeq }),
  historyFloorSeq: floor.historyFloorSeq,
  historyFloorKind: floor.compactionCheckpoint ? 'compaction' : 'none',
  isSplitTurn: split.isSplitTurn,
  foldedCount: split.folded.length,
  tailCount: split.tail.length
})

export const createContextCompactionNode = (input: {
  ctx: AiRunContext
  cache: HumanRuntimeCache
}) => {
  return async (state: HumanState): Promise<HumanState> => {
    input.ctx.checkCancelled()
    input.cache.currentState = state

    const retainTokens = resolveCompactionTailTokens(
      resolveEffectiveContextWindowTokens(input.ctx.humanRuntimeOverrides?.modelContextWindowTokens)
    )
    const currentRecords = await input.ctx.loadMessageLog()
    input.ctx.checkCancelled()
    const split = splitLogForCompactionTail(currentRecords, retainTokens)
    if (!split.folded.length) return returnToContextBudget(state)
    const { folded, history, turnPrefix, isSplitTurn, throughSeq } = split
    if (throughSeq === undefined) {
      throw createAiRunFailure({
        failureCode: 'internal_error',
        rawMessage: 'compaction_bookmark_unresolved'
      })
    }

    const startedAt = Date.now()
    const budgetTokensBefore = state.execution.contextBudget?.budgetTokens || 0
    const floor = resolveHistoryFloor(currentRecords)
    const cut = buildCompactionCut(split, throughSeq, floor)
    emitCompactionStarted({
      sendEvent: input.ctx.sendEvent,
      runId: input.ctx.runId
    })
    input.ctx.sendEvent({
      type: 'context_compaction_started',
      runId: input.ctx.runId,
      taskId: state.task.taskId,
      targetMessageCount: folded.length,
      budgetTokensBefore,
      thresholdTokens: state.execution.contextBudget?.contextWindowTokens || 0,
      createdAt: Date.now(),
      stage: 'human_brain',
      ...cut
    })

    const historyText = renderMessagesForCompaction(
      history.map((record) => record.entry),
      floor.compactionCheckpoint?.summary
    )
    const prefixText = isSplitTurn
      ? renderMessagesForCompaction(turnPrefix.map((record) => record.entry))
      : undefined
    const sourceHistoryTokenEstimate = estimateTextTokens(
      prefixText === undefined ? historyText : `${historyText}\n${prefixText}`
    )

    const summary = await summarize({
      ctx: input.ctx,
      taskId: state.task.taskId,
      historyText,
      prefixText
    })
    input.ctx.checkCancelled()
    const tokenEstimateAfter = estimateTextTokens(summary)
    const compactBlockId = randomUUID()
    const compactBlock = {
      id: compactBlockId,
      kind: 'compacted_history' as const,
      summary: summary.trim(),
      createdAt: Date.now(),
      tokenEstimateBefore: budgetTokensBefore,
      sourceHistoryTokenEstimate,
      tokenEstimateAfter
    }

    const checkpointEntry: ChatMessageLogEntry = {
      kind: 'annotation',
      eventType: 'compaction_checkpoint',
      payload: {
        compactBlockId,
        throughSeq,
        sourceMessageCount: folded.length,
        summary: compactBlock.summary
      }
    }
    const { isLoadable, budget } = getToolsetAccess(input.ctx)
    const requested = new Set<string>()
    const used = new Set<string>()
    for (const { entry } of split.tail) {
      if (entry.kind !== 'tool') continue
      used.add(entry.toolName)
      const loaded = entry.displayInput?.loadingSuccessfulNames
      if (entry.toolName === 'load_toolset' && entry.ok && Array.isArray(loaded)) {
        for (const id of loaded) if (typeof id === 'string') requested.add(id)
      }
    }
    const previous = state.toolsets.loadedToolsetIds
    const loadedToolsetIds = previous.filter(
      (id) =>
        isLoadable(id) &&
        (requested.has(id) || budget.getToolNames(id).some((name) => used.has(name)))
    )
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

    const projectedRecords: ChatMessageLogRecord[] = [
      ...currentRecords,
      {
        id: compactBlockId,
        partnerId: input.ctx.partnerId,
        runId: input.ctx.runId,
        seq: resolveMaxMessageLogSeq(currentRecords) + 1,
        entry: checkpointEntry,
        createdAt: Date.now()
      }
    ]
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
        hasCompressibleHistory: hasCompressibleCompactionHistory(projectedRecords, retainTokens),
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
      sourceMessageCount: folded.length,
      tokenEstimateBefore: budgetTokensBefore,
      sourceHistoryTokenEstimate,
      tokenEstimateAfter,
      summaryPreview: compactBlock.summary,
      completedAt: Date.now(),
      stage: 'human_brain',
      ...cut
    })

    return {
      ...returnToContextBudget(state),
      memory: {
        ...state.memory,
        compactions: [
          ...state.memory.compactions.filter((block) => block.kind !== 'compacted_history'),
          compactBlock
        ]
      }
    }
  }
}
