import {
  getAssistantToolItemCopy,
  pickToolDisplayInput
} from '../../../../shared/assistantToolCopy'
import { resolveRuntimeToolName } from '../../../../shared/runtimeCapabilities'
import { randomUUID } from 'node:crypto'
import type {
  AiRunContext,
  AiRunDeps,
  AiRunStartPayload,
  AiRunState,
  SubagentAssignment
} from '../types'
import type { AiRunEvent, SubagentUpdate } from '../../../../shared/types'
import type {
  BackgroundProcessEvent,
  BackgroundTask
} from '../../../../shared/workbench/backgroundTasks'
import { terminalSessionManager } from '../human/tools/terminal/TerminalSessionManager'
import { SubagentBlockedError } from './toolPolicy'

function publicProcessEvent(event: AiRunEvent): BackgroundProcessEvent | undefined {
  switch (event.type) {
    case 'terminal_review_started':
      return {
        ...event,
        commands: event.commands.map((command) => ({
          ...command,
          input: pickToolDisplayInput(command.input)
        }))
      }
    case 'assistant_process_thought':
    case 'terminal_review_resolved':
    case 'terminal_review_blocked':
      return event
    case 'assistant_process_group_started':
    case 'assistant_process_group_completed':
    case 'assistant_process_group_failed':
      // Tool items already create their group in the shared renderer.
      if (
        event.display?.kind === 'retry' ||
        event.display?.kind === 'compaction' ||
        event.groupId.endsWith(':llm-retry') ||
        event.groupId.endsWith(':compaction')
      )
        return event
      return
    case 'assistant_process_item_started':
    case 'assistant_process_item_completed':
    case 'assistant_process_item_failed': {
      if (event.display?.kind !== 'tool') return event
      const input = pickToolDisplayInput(event.display.input)
      return { ...event, display: { ...event.display, input } }
    }
    default:
      return undefined
  }
}

export const createSubagentDispatcher = (
  payload: AiRunStartPayload,
  deps: AiRunDeps,
  ctx: AiRunContext,
  run: (payload: AiRunStartPayload, deps: AiRunDeps) => Promise<AiRunState>
) => {
  const prepare = async (assignments: SubagentAssignment[], toolCallId: string) => {
    if (payload.parentToolCallId) throw new SubagentBlockedError('子任务不能再次派发')
    if (!assignments.length) throw new Error('子助手分配列表不能为空')
    const modelConfig = await ctx.getLlmConfig()
    ctx.checkCancelled()
    const agents = deps.subagentStore.enqueue(payload.partnerId, assignments)
    const sourceSignal = deps.abortSignal
    const activeChildren = new Set<() => void>()
    const cancelAll = (): void => activeChildren.forEach((cancel) => cancel())
    sourceSignal?.addEventListener('abort', cancelAll, { once: true })
    const children: SubagentUpdate[] = []
    const results = Promise.allSettled(
      assignments.map(async (assignment, index): Promise<SubagentUpdate> => {
        const agent = agents[index]
        const childRunId = randomUUID()
        let base: SubagentUpdate = { ...agent, toolCallId, childRunId }
        children.push(base)
        const controller = new AbortController()
        let startedAt: number | undefined
        let releaseSlot: (() => void) | undefined
        const stoppedStatus = (): 'interrupted' | 'cancelled' | undefined => {
          if (deps.isShuttingDown?.()) return 'interrupted'
          if (controller.signal.aborted || deps.isCancelled()) return 'cancelled'
          return undefined
        }
        const cancel = (): void => {
          controller.abort()
          if (startedAt !== undefined)
            void terminalSessionManager.closeByChatSession(childRunId).catch(() => {})
        }
        activeChildren.add(cancel)
        if (sourceSignal?.aborted) cancel()
        ctx.backgroundTasks.register(
          {
            id: childRunId,
            partnerId: payload.partnerId,
            runId: payload.runId,
            ownerRunId: ctx.ownerRunId,
            name: agent.name,
            avatarSeed: agent.agentId,
            kind: 'subagent',
            status: 'queued',
            createdAt: Date.now(),
            messages: [{ id: childRunId, kind: 'request', text: assignment.instruction }]
          },
          cancel
        )
        let updates = Promise.resolve()
        let blocker: string | undefined
        const actions = new Map<string, { text: string; messageId: string }>()
        let publicToolText = ''
        const processEvents: BackgroundProcessEvent[] = []
        let streamText = ''
        let streamRole: 'answer' | 'thought' = 'answer'
        let finished = false
        let lastAction: SubagentUpdate['action']
        const publish = (update: SubagentUpdate): Promise<void> => {
          const next = updates.then(async () => {
            deps.subagentStore.publish(
              deps.chatMessageLogStore,
              payload.partnerId,
              payload.runId,
              update
            )
            deps.sendEvent({
              type: 'subagent_updated',
              runId: payload.runId,
              partnerId: payload.partnerId,
              update,
              createdAt: Date.now()
            })
            if (
              (update.status === 'running' || update.status === 'waiting_approval') &&
              ctx.backgroundTasks.get(childRunId)?.status !== update.status
            ) {
              ctx.backgroundTasks.update(childRunId, { status: update.status, startedAt })
            }
          })
          // A failed snapshot must not prevent persisting the subsequent failure state.
          updates = next.catch(() => {})
          return next
        }
        const needParent = (message: string): never => {
          blocker = message
          throw new SubagentBlockedError(message)
        }
        const finalSnapshotMeta = (
          status: SubagentUpdate['status']
        ): Pick<SubagentUpdate, 'action' | 'elapsedMs'> =>
          status === 'cancelled' && startedAt !== undefined
            ? {
                ...(lastAction ? { action: lastAction } : {}),
                elapsedMs: Math.max(0, Date.now() - startedAt)
              }
            : {}
        const execute = async (): Promise<SubagentUpdate> => {
          let messageId: string = randomUUID()
          try {
            await ctx.waitForToolReceipt(toolCallId, controller.signal)
            if (!controller.signal.aborted) {
              await publish(base)
              releaseSlot = await ctx.backgroundTasks.acquireSubagentSlot(
                payload.partnerId,
                controller.signal
              )
            }
            const stopped = stoppedStatus()
            if (!releaseSlot || stopped) {
              const cancelled: SubagentUpdate = {
                ...base,
                status: stopped ?? 'cancelled',
                result: '已终止'
              }
              await publish(cancelled)
              return cancelled
            }
            startedAt = Date.now()
            base = { ...base, status: 'running' }
            await publish({ ...base, retry: null })
            // A task cancelled before its first graph step has no graph messages yet; preserve its original input on first execution.
            const input =
              assignment.agentId &&
              !(await deps.chatMessageLogStore.list(payload.partnerId, agent.agentId)).length
                ? `原任务：${agent.task}\n\n本次任务：${assignment.instruction}`
                : assignment.instruction
            controller.signal.throwIfAborted()
            const output = await run(
              {
                ...payload,
                runId: childRunId,
                subagentId: agent.agentId,
                ownerRunId: payload.ownerRunId || payload.runId,
                parentToolCallId: toolCallId,
                userMessageId: randomUUID(),
                assistantMessageId: randomUUID(),
                input,
                contentNodes: undefined
              },
              {
                ...deps,
                engineTask: undefined,
                modelConfig,
                hasPendingUserMessages: undefined,
                waitForPendingUserMessageSubmissions: undefined,
                abortSignal: controller.signal,
                isCancelled: () => controller.signal.aborted,
                requestApprovalBatch: async (request) => {
                  base = { ...base, status: 'waiting_approval' }
                  await publish(base)
                  const result = await deps.requestApprovalBatch({
                    ...request,
                    source: {
                      agentId: agent.agentId,
                      childRunId,
                      name: agent.name,
                      parentToolCallId: toolCallId
                    },
                    abortSignal: request.abortSignal
                      ? AbortSignal.any([controller.signal, request.abortSignal])
                      : controller.signal
                  })
                  if (!controller.signal.aborted) {
                    base = { ...base, status: 'running' }
                    await publish(base)
                  }
                  return result
                },
                requestUserQuestion: async () => needParent('子任务需要用户协助，请由主伙伴询问'),
                sendEvent: (event) => {
                  // Tool cleanup may finish after cancellation or graph completion.
                  if (finished || controller.signal.aborted) return
                  const visible = publicProcessEvent(event)
                  if (visible) {
                    if (visible.type === 'assistant_process_thought')
                      ctx.backgroundTasks.setStream(childRunId)
                    processEvents.push(visible)
                    ctx.backgroundTasks.update(childRunId, {
                      processEvents: processEvents.slice()
                    })
                  }
                  // The thought event is public assistant text accompanying this round of tool calls.
                  // Raw reasoning deltas, toolset state and lifecycle remain local.
                  if (event.type === 'assistant_brain_stream_started') {
                    messageId = event.roundId
                    streamText = ''
                    streamRole = 'answer'
                    ctx.backgroundTasks.setStream(childRunId)
                  } else if (event.type === 'assistant_brain_stream_classified') {
                    streamRole = 'thought'
                    ctx.backgroundTasks.setStream(childRunId, {
                      text: streamText,
                      role: streamRole
                    })
                  } else if (event.type === 'assistant_brain_stream_reset') {
                    messageId = randomUUID()
                    streamText = ''
                    streamRole = 'answer'
                    ctx.backgroundTasks.setStream(childRunId)
                  } else if (event.type === 'assistant_brain_stream_delta') {
                    streamText += event.text
                    ctx.backgroundTasks.setStream(childRunId, {
                      text: streamText,
                      role: streamRole
                    })
                  } else if (event.type === 'assistant_brain_stream_completed') {
                    ctx.backgroundTasks.setStream(childRunId, {
                      text: event.text,
                      role: event.role
                    })
                    if (event.text.trim())
                      void publish({ ...base, messageId, message: event.text.slice(0, 12000) })
                  } else if (
                    event.type === 'assistant_process_group_started' &&
                    event.display.kind === 'thinking'
                  ) {
                    publicToolText = ''
                  } else if (
                    event.type === 'assistant_process_group_started' &&
                    event.display.kind === 'retry'
                  ) {
                    void publish({
                      ...base,
                      messageId: `${childRunId}:retry`,
                      retry: {
                        attempt: event.display.attempt,
                        maxAttempts: event.display.maxAttempts,
                        ...(event.display.connection ? { connection: true } : {})
                      }
                    })
                  } else if (
                    (event.type === 'assistant_process_group_completed' ||
                      event.type === 'assistant_process_group_failed') &&
                    event.groupId.endsWith(':llm-retry')
                  ) {
                    void publish({ ...base, messageId: `${childRunId}:retry`, retry: null })
                  } else if (event.type === 'assistant_process_thought') {
                    publicToolText = event.text
                  } else if (event.type === 'tool_call_started') {
                    const toolName = resolveRuntimeToolName(event.toolName) ?? 'unnamed'
                    const text = publicToolText.trim()
                      ? publicToolText
                      : getAssistantToolItemCopy(toolName, 'running', event.input)
                          .detail.map((segment) => segment.text)
                          .join('')
                    const actionMessageId = publicToolText.trim() ? messageId : event.toolCallId
                    actions.set(event.toolCallId, { text, messageId: actionMessageId })
                    const action: NonNullable<SubagentUpdate['action']> = {
                      id: event.toolCallId,
                      toolName: event.toolName,
                      text,
                      status: 'running'
                    }
                    lastAction = action
                    void publish({
                      ...base,
                      messageId: actionMessageId,
                      action
                    })
                  } else if (event.type === 'tool_call_result') {
                    const action: NonNullable<SubagentUpdate['action']> = {
                      id: event.toolCallId,
                      toolName: event.toolName,
                      text: actions.get(event.toolCallId)?.text || '',
                      status: event.error || event.result?.ok === false ? 'failed' : 'completed',
                      feedback:
                        event.error ||
                        (typeof event.result?.data === 'object' &&
                        event.result.data &&
                        !Array.isArray(event.result.data) &&
                        typeof event.result.data.message === 'string'
                          ? event.result.data.message.slice(0, 2000)
                          : undefined)
                    }
                    lastAction = action
                    void publish({
                      ...base,
                      messageId: actions.get(event.toolCallId)?.messageId,
                      action
                    })
                  } else if (event.type === 'browser_command_result') {
                    deps.sendEvent({ ...event, runId: payload.runId, childRunId })
                  } else if (event.type === 'browser_panel_opened') {
                    deps.sendEvent({ ...event, runId: payload.runId, background: true })
                  } else if (event.type === 'file_artifact') {
                    deps.sendEvent({ ...event, runId: payload.runId })
                  }
                },
                recordLlmIo: deps.recordLlmIo
                  ? (record) =>
                      deps.recordLlmIo?.({
                        ...record,
                        ownerRunId: payload.ownerRunId || payload.runId,
                        agentId: agent.agentId,
                        parentToolCallId: toolCallId
                      })
                  : undefined
              }
            )
            finished = true
            const status =
              stoppedStatus() ??
              (blocker || output.needsParent
                ? 'blocked'
                : output.status === 'completed' || output.status === 'cancelled'
                  ? output.status
                  : 'failed')
            const update: SubagentUpdate = {
              ...base,
              status,
              result: (
                blocker ||
                (output.status === 'failed'
                  ? [output.error, output.failureRawMessage].filter(Boolean).join('：') ||
                    '未知错误'
                  : output.finalDeliveryMarkdown || output.error || '未知错误')
              ).slice(0, 12000),
              artifacts: output.finalArtifacts,
              ...finalSnapshotMeta(status)
            }
            await publish(update)
            return update
          } catch (error) {
            finished = true
            const status = stoppedStatus() ?? 'failed'
            const update: SubagentUpdate = {
              ...base,
              status,
              result: error instanceof Error ? error.message : String(error ?? ''),
              ...finalSnapshotMeta(status)
            }
            await publish(update)
            return update
          } finally {
            await updates
          }
        }
        try {
          const result = await execute()
          const snapshot = ctx.backgroundTasks.get(childRunId)
          const messages: BackgroundTask['messages'] = [
            ...(snapshot?.messages ?? []),
            {
              id: `${childRunId}:result`,
              kind: 'result',
              text: result.result || ''
            }
          ]
          await ctx.backgroundTasks.finish(
            childRunId,
            result.status === 'completed' ||
              result.status === 'cancelled' ||
              result.status === 'interrupted'
              ? result.status
              : 'failed',
            {
              messages,
              artifacts: result.artifacts
            }
          )
          return result
        } catch (error) {
          const snapshot = ctx.backgroundTasks.get(childRunId)
          await ctx.backgroundTasks.finish(childRunId, stoppedStatus() ?? 'failed', {
            messages: [
              ...(snapshot?.messages ?? []),
              {
                id: `${childRunId}:result`,
                kind: 'result',
                text: error instanceof Error ? error.message : String(error)
              }
            ]
          })
          throw error
        } finally {
          releaseSlot?.()
          activeChildren.delete(cancel)
        }
      })
    )
    void results.then((settled) => {
      sourceSignal?.removeEventListener('abort', cancelAll)
      for (const result of settled) {
        if (result.status === 'rejected') console.error('[SUBAGENT]', result.reason)
      }
    })
    return children
  }
  return { start: prepare }
}
