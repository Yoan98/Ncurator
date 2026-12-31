import { t } from '../../i18n'
import { getToolDisplayInput, getToolDisplayStatus } from '../../../../shared/assistantToolCopy'
import { isBackgroundTaskActive } from '../../../../shared/workbench/backgroundTasks'
import type {
  AssistantProcessDisplay,
  ChatMessageLogEntry,
  ChatMessageLogRecord,
  IpcJsonObject
} from '../../../../shared/types'
import { assistantProcessTextInLog } from '../../../../shared/thoughtText'
import { isBrainThinkingOpenInLog } from '../../../../shared/assistantProcessLiveness'
import {
  reduceAssistantProcessGroups,
  createDisplayProcessGroup,
  createDisplayProcessItem,
  removePendingTerminalReviewItems,
  resolveQuestionInteraction
} from './utils'
import type {
  AssistantProcessGroup,
  AssistantProcessStatus,
  AssistantProcessThought
} from './types'

export { projectApprovalReviews } from '../../../../shared/workbench/approvalReview'

// Older list_agent records only stored the JSON result. A truncated result has no usable identity.
function recordedDisplayInput(entry: Extract<ChatMessageLogEntry, { kind: 'tool' }>) {
  if (entry.displayInput || !entry.ok || entry.toolName !== 'list_agent') return entry.displayInput
  try {
    return getToolDisplayInput(entry.toolName, {}, JSON.parse(entry.content))
  } catch {
    return undefined
  }
}

export const projectProcessGroups = (input: {
  runId: string
  records: readonly Pick<ChatMessageLogRecord, 'entry' | 'seq' | 'createdAt'>[]
  runFinished?: boolean
}): {
  processGroups: AssistantProcessGroup[]
  processThoughts: AssistantProcessThought[]
  isBrainThinking: boolean
} => {
  const groupById = new Map<string, AssistantProcessGroup>()
  const orderedGroupIds = new Set<string>()
  const calls = new Map<string, { name: string; args: IpcJsonObject; at: number }>()
  const pendingQuestionToolCallIds: string[] = []
  let fallbackOrder = 0

  const resolveCreatedAt = (record: Pick<ChatMessageLogRecord, 'seq' | 'createdAt'>): number => {
    if (Number.isFinite(record.createdAt) && record.createdAt > 0) return record.createdAt
    // Stable fallback that preserves log order when createdAt is missing.
    return record.seq > 0 ? record.seq : ++fallbackOrder
  }

  const upsertGroup = (group: AssistantProcessGroup): void => {
    group = { ...group, subagents: group.subagents || groupById.get(group.id)?.subagents }
    orderedGroupIds.add(group.id)
    groupById.set(group.id, group)
  }

  const setTerminalReviewState = (
    toolCallId: string,
    terminalReviewState: NonNullable<AssistantProcessGroup['items'][number]['terminalReviewState']>
  ): void => {
    const group = groupById.get(`${input.runId}:tool:${toolCallId}`)
    if (!group) return
    upsertGroup({
      ...group,
      items: group.items.map((item) =>
        item.id === toolCallId ? { ...item, terminalReviewState } : item
      )
    })
  }

  for (const record of input.records) {
    const entry: ChatMessageLogEntry = record.entry
    if (entry.kind === 'annotation') {
      if (entry.eventType === 'subagent_updated') {
        const groups = reduceAssistantProcessGroups([...groupById.values()], {
          type: 'subagent_updated',
          runId: input.runId,
          update: entry.payload,
          createdAt: resolveCreatedAt(record)
        })
        groups.forEach(upsertGroup)
      } else if (entry.eventType === 'compaction_checkpoint') {
        const createdAt = resolveCreatedAt(record)
        upsertGroup(
          createDisplayProcessGroup({
            groupId: `${input.runId}:compaction:${record.seq}`,
            kind: 'compaction',
            display: { kind: 'compaction' },
            status: 'completed',
            createdAt,
            sourceEventType: 'assistant_process_group_started'
          })
        )
      } else if (
        entry.eventType === 'approval_requested' &&
        !entry.payload.source &&
        !input.runFinished
      ) {
        // A running computer operation has no tool result yet when reopening a permission prompt.
        for (const request of entry.payload.items) {
          const id = request.originToolCallId
          if (!request.computerUse || !id) continue
          const groupId = `${input.runId}:tool:${id}`
          const call = calls.get(id)
          if (!call || groupById.has(groupId)) continue
          reduceAssistantProcessGroups([], {
            type: 'assistant_process_item_started',
            runId: input.runId,
            groupId,
            itemId: id,
            display: { kind: 'tool', toolName: 'cua_run_code', input: call.args },
            createdAt: call.at
          }).forEach(upsertGroup)
        }
      } else if (entry.eventType === 'terminal_review_started') {
        for (const commandId of entry.payload.commandIds) {
          const createdAt = calls.get(commandId)?.at ?? resolveCreatedAt(record)
          const display: AssistantProcessDisplay = {
            kind: 'tool',
            toolName: calls.get(commandId)?.name ?? 'terminal_run',
            input: calls.get(commandId)?.args || {}
          }
          const item = createDisplayProcessItem({
            itemId: commandId,
            display,
            status: 'running',
            createdAt,
            sourceEventType: 'terminal_review_started',
            terminalReviewState: 'reviewing'
          })
          const group = createDisplayProcessGroup({
            groupId: `${input.runId}:tool:${commandId}`,
            kind: 'toolset',
            display,
            status: 'running',
            createdAt,
            sourceEventType: 'assistant_process_group_started'
          })
          upsertGroup({ ...group, items: [item] })
        }
      } else if (entry.eventType === 'terminal_review_resolved') {
        for (const decision of entry.payload.decisions) {
          const group = groupById.get(`${input.runId}:tool:${decision.commandId}`)
          if (!group) continue
          upsertGroup({
            ...group,
            items: group.items.map((item) =>
              item.id !== decision.commandId
                ? item
                : {
                    ...item,
                    terminalReviewState:
                      decision.decision === 'auto_approve'
                        ? 'ready_to_execute'
                        : decision.decision === 'reject'
                          ? 'not_executed'
                          : 'waiting_approval',
                    terminalReviewDecision: decision.decision
                  }
            )
          })
        }
      } else if (entry.eventType === 'approval_batch_resolved') {
        for (const item of entry.payload.items) {
          setTerminalReviewState(
            item.toolCallId,
            item.action === 'approve' ? 'ready_to_execute' : 'not_executed'
          )
        }
        for (const toolCallId of entry.payload.notExecutedToolCallIds || []) {
          setTerminalReviewState(toolCallId, 'not_executed')
        }
      } else if (
        entry.eventType === 'human_interaction_resolved' &&
        entry.payload.kind === 'question'
      ) {
        const toolCallId = pendingQuestionToolCallIds.shift()
        if (toolCallId) {
          const group = groupById.get(`${input.runId}:tool:${toolCallId}`)
          const item = group?.items.find((candidate) => candidate.id === toolCallId)
          if (item?.interaction) {
            const result = entry.payload.result
            const answers = Array.isArray(result.answers)
              ? result.answers.filter(
                  (
                    answer
                  ): answer is {
                    questionId: string
                    selectedOptionIds: string[]
                    userText?: string
                  } => {
                    if (!answer || typeof answer !== 'object' || Array.isArray(answer)) return false
                    const candidate = answer as {
                      questionId?: unknown
                      selectedOptionIds?: unknown
                      userText?: unknown
                    }
                    return (
                      typeof candidate.questionId === 'string' &&
                      Array.isArray(candidate.selectedOptionIds) &&
                      candidate.selectedOptionIds.every((value) => typeof value === 'string') &&
                      (candidate.userText === undefined || typeof candidate.userText === 'string')
                    )
                  }
                )
              : undefined
            item.interaction = { ...item.interaction, answers }
          }
        }
      }
      continue
    }

    if (entry.kind === 'assistant') {
      for (const call of entry.toolCalls) {
        // Calls in one reply share a timestamp and can finish out of order.
        orderedGroupIds.add(`${input.runId}:tool:${call.id}`)
        calls.set(call.id, { name: call.name, args: call.args, at: resolveCreatedAt(record) })
      }
      continue
    }

    if (entry.kind === 'tool') {
      const groupId = `${input.runId}:tool:${entry.toolCallId}`
      const existingGroup = groupById.get(groupId)
      const existingItem = existingGroup?.items.find(
        (candidate) => candidate.id === entry.toolCallId
      )
      const display: AssistantProcessDisplay = {
        kind: 'tool',
        toolName: entry.toolName,
        input: recordedDisplayInput(entry) ?? calls.get(entry.toolCallId)?.args ?? {}
      }
      const status: AssistantProcessStatus = getToolDisplayStatus(
        display.input,
        entry.ok ? 'completed' : 'failed'
      )
      const createdAt = calls.get(entry.toolCallId)?.at ?? resolveCreatedAt(record)
      const item = createDisplayProcessItem({
        itemId: entry.toolCallId,
        display,
        status,
        createdAt: existingItem?.createdAt || createdAt,
        sourceEventType: existingItem?.sourceEventType || 'assistant_process_item_started',
        existing: existingItem,
        terminalReviewState:
          existingItem?.terminalReviewState === 'not_executed' ? 'not_executed' : null
      })
      if (!entry.ok) item.error = entry.error || entry.content
      if (entry.toolName === 'read_chat_history' && entry.ok) item.historyResult = entry.content
      const interaction = resolveQuestionInteraction(item)
      const group = createDisplayProcessGroup({
        groupId,
        kind: 'toolset',
        display,
        status,
        createdAt: existingGroup?.createdAt || createdAt,
        sourceEventType: existingGroup?.sourceEventType || 'assistant_process_group_started'
      })
      upsertGroup({
        ...group,
        items: [interaction ? { ...item, interaction } : item]
      })
      if (interaction) pendingQuestionToolCallIds.push(entry.toolCallId)
    }
  }

  const processThoughts = Array.from(
    assistantProcessTextInLog(input.records),
    ({ record, text }): AssistantProcessThought => ({
      id: `${input.runId}:thought:seq:${record.seq}`,
      text,
      createdAt: resolveCreatedAt(record),
      sourceEventType: 'assistant_process_thought'
    })
  ).sort((left, right) => left.createdAt - right.createdAt)
  const projectedGroups = [...orderedGroupIds]
    .map((id) => groupById.get(id))
    .filter((group): group is AssistantProcessGroup => Boolean(group))
    .sort((left, right) => left.createdAt - right.createdAt)
  for (const group of projectedGroups) {
    if (group.subagents)
      group.subagents = group.subagents.map((child) =>
        input.runFinished && isBackgroundTaskActive(child.status)
          ? {
              ...child,
              status: 'interrupted',
              result: t(($) => $.workbench.executionWasInterruptedBeforeACompleteResultWasReceived)
            }
          : child
      )
  }
  const processGroups = input.runFinished
    ? removePendingTerminalReviewItems(projectedGroups)
    : projectedGroups

  const isBrainThinking = isBrainThinkingOpenInLog(input.records, input.runFinished)

  return { processGroups, processThoughts, isBrainThinking }
}
