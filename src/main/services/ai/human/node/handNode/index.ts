import { getToolDisplayInput } from '../../../../../../shared/assistantToolCopy'
import { randomUUID } from 'node:crypto'
import type {
  ChatMessageImageRef,
  ChatMessageLogEntry,
  JsonObject
} from '../../../../../../shared/types'
import type { AiRunContext } from '../../../types'
import { emitToolProcessCompleted, emitToolProcessStarted } from '../../../events/processEvents'
import { extractArtifactRefsFromToolResults, mergeArtifactRefs } from '../../../utils/artifacts'
import { buildModelToolResultDelivery } from '../../shared/modelToolResult'
import { buildToolFeedback } from '../../shared/toolFeedback'
import { resolveToolErrorMessage } from '../../shared/toolError'
import { buildToolCallDisplayText } from '../../shared/toolResultRenderers'
import { assertExternalLoadedToolsetIds } from '../../toolsets'
import { readStringArg } from '../../tools/utils/toolSpecUtils'
import { resolveTerminalWorkdir } from '../../tools/terminal/workingDirectory'
import { terminalSessionManager } from '../../tools/terminal/TerminalSessionManager'
import { analyzeTerminalCommandPolicy } from '../../tools/terminal/commandPolicy'
import type { HumanRuntimeCache, HumanState, ToolCallResult } from '../../types'
import { runHandBatches, type HandCall } from './schedule'
import { currentAiLog, type ToolLogStatus } from '../../../../logging/AiPerformanceLog'
import { executeToolCall } from './toolExecutor'
import { returnToBrainAfterTrace, returnToDispatch } from '../utils/stateTransitions'
import { appendLogEntriesToCache } from '../../memory/conversationLogMessages'
import {
  buildTerminalReviewAnnotation,
  buildTerminalReviewStartedAnnotation,
  reviewTerminalCommands,
  type TerminalReviewCandidate
} from './terminalReview'

const isTerminalCall = (toolName: string): boolean =>
  toolName === 'terminal_run' || toolName === 'terminal_write_stdin'

type ApprovalCandidate = TerminalReviewCandidate & {
  description: string
  itemId: string
  order: number
  toolName: string
  reason: string
}

const collectApprovalBatchItems = (input: {
  calls: HandCall[]
  ctx: AiRunContext
  invalid: Map<string, string>
}): ApprovalCandidate[] => {
  return input.calls.flatMap<ApprovalCandidate>((call, index) => {
    if (
      call.toolName === 'terminal_write_stdin' &&
      typeof call.args.chars === 'string' &&
      call.args.chars.length
    ) {
      const terminalId = readStringArg(call.args, 'terminalId') ?? ''
      const ctx = input.ctx
      try {
        const { evidence, input: approvedInput } = terminalSessionManager.prepareInput(
          {
            terminalId,
            chatSessionId: ctx.isSubagent ? ctx.runId : ctx.partnerId,
            workspaceId: ''
          },
          call.toolCallId,
          call.args.chars,
          ctx
        )
        return [
          {
            commandId: call.toolCallId,
            itemId: call.toolCallId,
            order: index,
            toolName: call.toolName,
            command: JSON.stringify(approvedInput),
            description: '向终端发送输入',
            evidence,
            tty: true,
            reason: '输入可能执行新指令或确认当前程序的操作'
          }
        ]
      } catch (error) {
        input.invalid.set(
          call.toolCallId,
          error instanceof Error ? error.message : 'terminal_not_found'
        )
        return []
      }
    }
    if (call.toolName === 'terminal_run') {
      const command = readStringArg(call.args, 'command')
      if (!command) return []
      const riskPolicy = analyzeTerminalCommandPolicy(command, input.ctx.platform)
      if (riskPolicy.executionPolicy === 'auto_allow') return []
      return [
        {
          commandId: call.toolCallId,
          itemId: call.toolCallId,
          order: index,
          toolName: call.toolName,
          command,
          description: readStringArg(call.args, 'description') || command,
          workdir: resolveTerminalWorkdir(readStringArg(call.args, 'workdir')),
          tty: call.args.tty === true,
          reason: riskPolicy.reason
        }
      ]
    }

    return []
  })
}

const executeHandCalls = async (input: {
  calls: HandCall[]
  ctx: AiRunContext
  cache: HumanRuntimeCache
  taskId: string
  loadedToolsetIds: HumanState['toolsets']['loadedToolsetIds']
}): Promise<ToolCallResult[]> => {
  const log = currentAiLog()
  return runHandBatches(
    input.calls,
    async (call, batch, size) => {
      const started = Date.now()
      let status: ToolLogStatus = 'interrupted'
      try {
        const result = await executeToolCall({
          ctx: input.ctx,
          cache: input.cache,
          taskId: input.taskId,
          loadedToolsetIds: input.loadedToolsetIds,
          ...call
        })
        const data = result.data
        const terminalStatus =
          call.toolName.startsWith('terminal_') &&
          data &&
          typeof data === 'object' &&
          !Array.isArray(data)
            ? data.status
            : undefined
        status =
          !result.ok || terminalStatus === 'failed'
            ? 'failed'
            : terminalStatus === 'running' || terminalStatus === 'cancelled'
              ? terminalStatus
              : 'completed'
        return result
      } finally {
        log?.tool(call.toolName, status, Date.now() - started, batch, size, call.toolCallId)
      }
    },
    () => input.ctx.checkCancelled()
  )
}

const appendToolMessages = async (input: {
  cache: HumanRuntimeCache
  ctx: AiRunContext
  calls: HandCall[]
  results: ToolCallResult[]
}): Promise<
  Array<{
    toolCallId: string
    toolName: string
    ok: boolean
    content: string
    displayInput?: JsonObject
    error?: string
    images?: ChatMessageImageRef[]
  }>
> => {
  const transcriptEntries: Array<{
    toolCallId: string
    toolName: string
    ok: boolean
    content: string
    displayInput?: JsonObject
    error?: string
    images?: ChatMessageImageRef[]
  }> = []
  for (let index = 0; index < input.calls.length; index += 1) {
    const call = input.calls[index]
    const result = input.results[index]
    if (!result) continue
    const delivery = await buildModelToolResultDelivery({
      ctx: input.ctx,
      toolCallId: call.toolCallId,
      args: call.args,
      result
    })
    transcriptEntries.push({
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      ok: delivery.ok,
      content: delivery.content,
      displayInput: getToolDisplayInput(call.toolName, call.args, result.data),
      error: delivery.ok
        ? undefined
        : !result.ok
          ? resolveToolErrorMessage(call.toolName, result.data)
          : delivery.content,
      images: result.ok ? result.imageRefs : undefined
    })
  }
  appendLogEntriesToCache(
    input.cache,
    transcriptEntries.map((entry) => ({
      kind: 'tool' as const,
      toolCallId: entry.toolCallId,
      toolName: entry.toolName,
      ok: entry.ok,
      content: entry.content,
      displayInput: entry.displayInput,
      error: entry.error,
      images: entry.images
    }))
  )
  return transcriptEntries
}

const buildApprovalBlockedToolMessage = (input: {
  decision: { action: 'approve' | 'reject' | 'guide'; message?: string }
  command: string
}): string => {
  if (input.decision.action === 'reject') {
    return `用户未批准此操作，未执行：${input.command}`
  }
  if (input.decision.action === 'guide') {
    return `用户补充了要求，此操作未执行：${input.command}。用户要求：${String(
      input.decision.message || ''
    ).trim()}`
  }
  return `此操作已获批准，但同批次有其他操作未获批准，因此未执行：${input.command}`
}

const buildApprovalBatchResolvedAnnotation = (input: {
  batchId: string
  decisions: Array<{ itemId: string; action: 'approve' | 'reject' | 'guide'; message?: string }>
  notExecutedToolCallIds?: string[]
  approvalItems: Array<{
    itemId: string
    toolName: string
    command: string
    workdir?: string
    description: string
  }>
}): ChatMessageLogEntry => {
  const decisionByItemId = new Map(input.decisions.map((decision) => [decision.itemId, decision]))
  return {
    kind: 'annotation',
    eventType: 'approval_batch_resolved',
    payload: {
      batchId: input.batchId,
      notExecutedToolCallIds: input.notExecutedToolCallIds,
      items: input.approvalItems.map((item) => {
        const decision = decisionByItemId.get(item.itemId)
        return {
          toolCallId: item.itemId,
          toolName: item.toolName,
          command: item.command,
          workdir: item.workdir,
          description: item.description,
          action: decision?.action || 'reject',
          message:
            typeof decision?.message === 'string' && decision.message.trim()
              ? decision.message.trim()
              : undefined
        }
      })
    }
  }
}

const appendBlockedApprovalToolMessages = (input: {
  feedback?: Map<string, string>
  cache: HumanRuntimeCache
  ctx: AiRunContext
  calls: HandCall[]
  decisions: Array<{ itemId: string; action: 'approve' | 'reject' | 'guide'; message?: string }>
  approvalItems: Array<{ itemId: string; order: number; toolName: string; command: string }>
}): ChatMessageLogEntry[] => {
  const decisionByItemId = new Map(input.decisions.map((decision) => [decision.itemId, decision]))
  const transcriptEntries: ChatMessageLogEntry[] = []

  const approvalItemByOrder = new Map(input.approvalItems.map((item) => [item.order, item]))

  input.calls.forEach((call, order) => {
    const item = approvalItemByOrder.get(order)
    const decision = item ? decisionByItemId.get(item.itemId) : undefined
    const message =
      input.feedback?.get(call.toolCallId) ??
      (item && decision
        ? buildApprovalBlockedToolMessage({ decision, command: item.command })
        : '同批次有操作未获批准，此工具调用未执行。')
    emitToolProcessStarted({
      sendEvent: input.ctx.sendEvent,
      runId: input.ctx.runId,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      args: call.args,
      terminalReviewState: isTerminalCall(call.toolName) ? 'not_executed' : undefined
    })
    emitToolProcessCompleted({
      sendEvent: input.ctx.sendEvent,
      runId: input.ctx.runId,
      toolCallId: call.toolCallId,
      toolName: call.toolName,
      ok: false,
      error: message
    })
    transcriptEntries.push(
      buildToolFeedback({
        toolCallId: call.toolCallId,
        toolName: call.toolName,
        ok: false,
        errorMessage: message
      })
    )
  })

  appendLogEntriesToCache(input.cache, transcriptEntries)
  return transcriptEntries
}

export const createHandNode = (input: { ctx: AiRunContext; cache: HumanRuntimeCache }) => {
  return async (state: HumanState): Promise<HumanState> => {
    input.ctx.checkCancelled()
    assertExternalLoadedToolsetIds(state.toolsets.loadedToolsetIds)
    input.cache.currentState = state

    const pendingRound = state.execution.pendingRound
    if (!pendingRound || pendingRound.nextAction.action !== 'hand') {
      return returnToDispatch(state)
    }

    const rawCalls = pendingRound.nextAction.calls
    const calls: HandCall[] = Array.isArray(rawCalls)
      ? rawCalls.flatMap((call) => {
          if (!call || typeof call !== 'object' || Array.isArray(call)) return []
          const candidate = call as Record<string, unknown>
          if (typeof candidate.toolCallId !== 'string' || !candidate.toolCallId.trim()) return []
          if (typeof candidate.toolName !== 'string' || !candidate.toolName.trim()) return []
          if (
            !candidate.args ||
            typeof candidate.args !== 'object' ||
            Array.isArray(candidate.args)
          )
            return []
          return [
            {
              toolCallId: candidate.toolCallId,
              toolName: candidate.toolName,
              args: candidate.args as JsonObject
            }
          ]
        })
      : []

    if (calls.length === 0) {
      return returnToDispatch(state)
    }

    const ids = calls
      .filter((c) => c.toolName === 'terminal_write_stdin' && !c.args.action)
      .map((c) => readStringArg(c.args, 'terminalId') ?? '')
    return terminalSessionManager.withInteractions(ids, () => runReviewedCalls(input, state, calls))
  }
}

async function runReviewedCalls(
  input: { ctx: AiRunContext; cache: HumanRuntimeCache },
  state: HumanState,
  calls: HandCall[]
): Promise<HumanState> {
  input.ctx.checkCancelled()
  const blocked = async (feedback: Map<string, string>) => {
    const entries = appendBlockedApprovalToolMessages({
      ...input,
      calls,
      feedback,
      approvalItems: [],
      decisions: []
    })
    await input.ctx.appendMessageLog(entries)
    input.ctx.sendEvent({
      type: 'terminal_review_blocked',
      runId: input.ctx.runId,
      toolCallIds: calls.filter((c) => isTerminalCall(c.toolName)).map((c) => c.toolCallId),
      createdAt: Date.now()
    })
    input.cache.toolCallCount += calls.length
    return returnToDispatch(state)
  }
  const invalid = new Map<string, string>()
  const policyStart = Date.now()
  const reviewCandidates =
    input.ctx.executionPermission === 'full_access'
      ? []
      : collectApprovalBatchItems({ calls, ctx: input.ctx, invalid })
  if (calls.some((c) => isTerminalCall(c.toolName)))
    currentAiLog()?.approval('policy', Date.now() - policyStart, {
      candidates: reviewCandidates.length
    })
  if (invalid.size) return blocked(invalid)
  let approvalItems: typeof reviewCandidates = []
  if (reviewCandidates.length > 0) {
    const reviewId = randomUUID()
    const reviewStartedAt = Date.now()
    await input.ctx.appendMessageLog([
      buildTerminalReviewStartedAnnotation({ reviewId, commands: reviewCandidates })
    ])
    input.ctx.sendEvent({
      type: 'terminal_review_started',
      runId: input.ctx.runId,
      reviewId,
      commands: reviewCandidates.map((candidate) => ({
        commandId: candidate.commandId,
        toolName: candidate.toolName,
        input: calls.find((call) => call.toolCallId === candidate.commandId)?.args || {}
      })),
      createdAt: reviewStartedAt
    })
    const reviewResult = await reviewTerminalCommands({
      ctx: input.ctx,
      taskId: state.task.taskId,
      userInput: state.task.userInput,
      commands: reviewCandidates,
      pendingIds: new Set(calls.map((c) => c.toolCallId))
    })
    const rejected = reviewResult.decisions.filter((d) => d.decision === 'reject')
    if (rejected.length && input.cache.previousTerminalRejection) {
      for (const item of rejected) item.decision = 'needs_human_review'
    }
    input.cache.previousTerminalRejection = reviewResult.decisions.some(
      (d) => d.decision === 'reject'
    )

    await input.ctx.appendMessageLog([
      buildTerminalReviewAnnotation({ reviewId, result: reviewResult })
    ])
    input.ctx.sendEvent({
      type: 'terminal_review_resolved',
      runId: input.ctx.runId,
      reviewId,
      decisions: reviewResult.decisions.map(({ commandId, decision }) => ({
        commandId,
        decision
      })),
      completedAt: Date.now()
    })
    if (input.cache.previousTerminalRejection) {
      return blocked(
        new Map(
          rejected.map((item) => [
            item.commandId,
            'AI 审核拒绝，本次操作未执行。' +
              item.reason +
              ' 请调整方案或向用户确认，不得绕过该决定。'
          ])
        )
      )
    }
    const decisionById = new Map(
      reviewResult.decisions.map((decision) => [decision.commandId, decision])
    )
    approvalItems = reviewCandidates.filter(
      (candidate) => decisionById.get(candidate.commandId)?.decision !== 'auto_approve'
    )
  }

  if (approvalItems.length > 0) {
    const batchId = randomUUID()
    const waitStart = Date.now()
    const approvalBatchResult = await input.ctx.requestApprovalBatch({
      runId: input.ctx.runId,
      taskId: state.task.taskId,
      batchId,
      items: approvalItems.map(
        ({ itemId, order, toolName, command, description, reason, workdir, evidence }) => ({
          itemId,
          order,
          toolName,
          description,
          reason,
          workdir,
          command: evidence
            ? [
                (
                  '终端 ' +
                  (input.ctx.backgroundTasks.get(evidence.terminalId)?.terminalNumber ?? '')
                ).trim(),
                '启动命令 ' + evidence.launchCommand,
                '启动目录 ' + evidence.launchDirectory,
                '最近输入 ' + JSON.stringify(evidence.recentInput),
                '最近输出 ' + JSON.stringify(evidence.recentOutput),
                '本次输入 ' + command
              ].join('\n')
            : command
        })
      ),
      stage: 'human_hand'
    })
    currentAiLog()?.approval('human', Date.now() - waitStart, { count: approvalItems.length })
    if (!approvalBatchResult.accepted) {
      input.ctx.checkCancelled()
      throw new Error(approvalBatchResult.error)
    }

    const approved = new Set(
      approvalBatchResult.decisions
        .filter((item) => item.action === 'approve')
        .map((item) => item.itemId)
    )
    const allApproved =
      approvalItems.length === approvalBatchResult.decisions.length &&
      approvalItems.every((item) => approved.has(item.itemId))
    const notExecutedToolCallIds = allApproved
      ? undefined
      : calls.filter((call) => isTerminalCall(call.toolName)).map((call) => call.toolCallId)
    const approvalResolvedAnnotation = buildApprovalBatchResolvedAnnotation({
      batchId,
      decisions: approvalBatchResult.decisions,
      approvalItems,
      notExecutedToolCallIds
    })
    if (!allApproved) {
      const blockedTranscriptEntries = appendBlockedApprovalToolMessages({
        cache: input.cache,
        ctx: input.ctx,
        calls,
        decisions: approvalBatchResult.decisions,
        approvalItems
      })
      await input.ctx.appendMessageLog([approvalResolvedAnnotation, ...blockedTranscriptEntries])
      if (notExecutedToolCallIds?.length) {
        input.ctx.sendEvent({
          type: 'terminal_review_blocked',
          runId: input.ctx.runId,
          toolCallIds: notExecutedToolCallIds,
          createdAt: Date.now()
        })
      }
      input.cache.toolCallCount += calls.length
      return returnToDispatch(state)
    }
    await input.ctx.appendMessageLog([approvalResolvedAnnotation])
  }

  const results = await executeHandCalls({
    calls,
    ctx: input.ctx,
    cache: input.cache,
    taskId: state.task.taskId,
    loadedToolsetIds: state.toolsets.loadedToolsetIds
  })
  const readyState = input.cache.currentState || state
  input.cache.toolCallCount += results.length

  const toolTranscript = await appendToolMessages({
    cache: input.cache,
    ctx: input.ctx,
    calls,
    results
  })
  await input.ctx.appendMessageLog(
    toolTranscript.map((entry) => ({
      kind: 'tool' as const,
      toolCallId: entry.toolCallId,
      toolName: entry.toolName,
      ok: entry.ok,
      content: entry.content,
      displayInput: entry.displayInput,
      error: entry.error,
      images: entry.images
    }))
  )

  const artifacts = mergeArtifactRefs(
    readyState.execution.artifacts,
    extractArtifactRefsFromToolResults(results)
  )
  return returnToBrainAfterTrace({
    ctx: input.ctx,
    cache: input.cache,
    state: readyState,
    traceItems: results.map((result) => ({
      action: 'call_tool',
      publicNarrative: buildToolCallDisplayText(result),
      resultStatus: result.ok ? 'ok' : 'error',
      toolName: result.toolName,
      summary: buildToolCallDisplayText(result)
    })),
    stage: 'human_hand',
    overrides: {
      execution: {
        lastToolResults: results,
        artifacts
      },
      memory: {
        ...state.memory
      }
    }
  })
}
