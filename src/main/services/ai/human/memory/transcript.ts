import type { SubagentAssignment } from '../../types'
import { isBackgroundTaskActive, isLogInput } from '../../../../../shared/workbench/backgroundTasks'
import { AIMessage, HumanMessage, ToolMessage, type BaseMessage } from '@langchain/core/messages'
import type {
  CompactionCheckpoint,
  ChatMessageLogPlanItem,
  ChatMessageLogRecord,
  SubagentUpdate
} from '../../../../../shared/types'
import { createCompactedBrainUserMessage } from '../node/utils/messageTail'
import { wrapCompactionCheckpointContent } from '../prompts/compaction'
import { messagesFromLogEntries } from './conversationLogMessages'

const INTERRUPTED_TOOL_CONTENT = '错误：本次运行已中断，该工具调用尚未执行。'

const formatElapsed = (elapsedMs?: number): string | undefined => {
  if (elapsedMs === undefined || !Number.isFinite(elapsedMs) || elapsedMs < 0) return undefined
  const totalSeconds = Math.round(elapsedMs / 1000)
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  return minutes > 0 ? `${minutes} 分 ${seconds} 秒` : `${seconds} 秒`
}

const describeCancelledChild = (child: SubagentUpdate): string => {
  const parts = [child.result?.trim() || '已取消']
  const elapsed = formatElapsed(child.elapsedMs)
  if (elapsed) parts.push(`已运行 ${elapsed}`)
  const action = child.action?.text.trim()
  if (action) parts.push(`最后动作：${action}`)
  if (child.agentId) parts.push(`可用 agentId ${child.agentId} 续跑`)
  return parts.join('；')
}

export const repairInterruptedToolCalls = (
  messages: BaseMessage[],
  records: readonly ChatMessageLogRecord[] = []
): BaseMessage[] => {
  const childResults = new Map<string, Map<string, SubagentUpdate>>()
  for (const record of records) {
    if (record.entry.kind !== 'annotation' || record.entry.eventType !== 'subagent_updated')
      continue
    const update = record.entry.payload
    const children = childResults.get(update.toolCallId) || new Map()
    children.set(update.childRunId, update)
    childResults.set(update.toolCallId, children)
  }
  const satisfied = new Set<string>()
  for (const message of messages) {
    if (message.getType() !== 'tool') continue
    const id = (message as ToolMessage).tool_call_id
    if (typeof id === 'string' && id) satisfied.add(id)
  }

  const repaired: BaseMessage[] = []
  const pendingInterrupted: ToolMessage[] = []
  for (const message of messages) {
    const type = message.getType()
    if (type === 'ai') {
      repaired.push(...pendingInterrupted)
      pendingInterrupted.length = 0
      repaired.push(message)
      const calls = (message as AIMessage).tool_calls
      if (!Array.isArray(calls)) continue
      for (const call of calls) {
        const id = typeof call.id === 'string' ? call.id : ''
        if (!id || satisfied.has(id)) continue
        const remainingChildren = [...(childResults.get(id)?.values() || [])]
        pendingInterrupted.push(
          new ToolMessage({
            content:
              call.name === 'delegate_to_subagent'
                ? JSON.stringify({
                    children: Array.isArray(call.args?.agents)
                      ? call.args.agents.map((assignment: SubagentAssignment) => {
                          const childIndex = remainingChildren.findIndex((child) =>
                            assignment.agentId
                              ? child.agentId === assignment.agentId
                              : child.name === assignment.name &&
                                child.task === assignment.instruction
                          )
                          const completed =
                            childIndex >= 0 ? remainingChildren.splice(childIndex, 1)[0] : undefined
                          if (completed?.status === 'cancelled')
                            return { ...completed, result: describeCancelledChild(completed) }
                          return completed && !isBackgroundTaskActive(completed.status)
                            ? completed
                            : {
                                ...(completed || assignment),
                                status: 'interrupted',
                                result: '执行被中断，未收到完整结果'
                              }
                        })
                      : [],
                    interrupted: true
                  })
                : INTERRUPTED_TOOL_CONTENT,
            tool_call_id: id
          })
        )
      }
      continue
    }
    if (type === 'tool') {
      repaired.push(message)
      continue
    }
    repaired.push(...pendingInterrupted)
    pendingInterrupted.length = 0
    repaired.push(message)
  }
  repaired.push(...pendingInterrupted)
  return repaired
}

export type MessageLogProjection = {
  messages: BaseMessage[]
  plan: ChatMessageLogPlanItem[]
  loadedToolsetIds: string[]
  compactionCheckpoint?: CompactionCheckpoint & { createdAt: number }
  historyFloorSeq: number
}

export const orderMessageLogBySeq = (records: ChatMessageLogRecord[]): ChatMessageLogRecord[] =>
  [...records].sort((a, b) => a.seq - b.seq)

export const checkpointMessages = (checkpoint?: CompactionCheckpoint): BaseMessage[] =>
  checkpoint
    ? [
        ...checkpoint.retainedUserMessages.map((user) => new HumanMessage(user.content)),
        createCompactedBrainUserMessage(wrapCompactionCheckpointContent(checkpoint.summary))
      ]
    : []

export type HistoryFloor = {
  historyFloorSeq: number
  compactionCheckpoint?: MessageLogProjection['compactionCheckpoint']
}

export const resolveHistoryFloor = (records: readonly ChatMessageLogRecord[]): HistoryFloor => {
  let latestSeq = -1
  let compactionCheckpoint: HistoryFloor['compactionCheckpoint']
  for (const { entry, seq, createdAt } of records) {
    if (
      entry.kind !== 'annotation' ||
      entry.eventType !== 'compaction_checkpoint' ||
      seq < latestSeq
    )
      continue
    latestSeq = seq
    compactionCheckpoint = {
      ...entry.payload,
      retainedUserMessages: entry.payload.retainedUserMessages ?? [],
      createdAt
    }
  }
  return {
    historyFloorSeq: compactionCheckpoint?.throughSeq ?? -1,
    compactionCheckpoint
  }
}

// The graph reads plan and toolsets separately. Usage estimates also need the exact model inputs.
export const projectMessageLogRecords = (
  records: ChatMessageLogRecord[],
  options?: { includeUserEntries?: boolean }
): MessageLogProjection => {
  const ordered = orderMessageLogBySeq(records)
  const floor = resolveHistoryFloor(ordered)
  const projectedRecords = ordered.filter((record) => record.seq > floor.historyFloorSeq)
  const projectedEntries = projectedRecords.map((record) => record.entry)
  const messages = messagesFromLogEntries(
    options?.includeUserEntries
      ? projectedEntries
      : projectedEntries.filter((entry) => !isLogInput(entry))
  )
  if (options?.includeUserEntries)
    messages.unshift(...checkpointMessages(floor.compactionCheckpoint))
  let plan: ChatMessageLogPlanItem[] = []
  let loadedToolsetIds: string[] = []
  for (const record of ordered) {
    const entry = record.entry
    if (entry.kind === 'annotation' && entry.eventType === 'plan_updated') {
      plan = entry.payload.plan.map((item) => ({ ...item }))
    } else if (entry.kind === 'annotation' && entry.eventType === 'finalizing_started') {
      plan = []
    } else if (entry.kind === 'annotation' && entry.eventType === 'toolset_state_updated') {
      if (Array.isArray(entry.payload?.loadedToolsetIds)) {
        loadedToolsetIds = entry.payload.loadedToolsetIds.filter(
          (id): id is string => typeof id === 'string'
        )
      }
    }
  }

  return {
    messages: repairInterruptedToolCalls(messages, ordered),
    plan,
    loadedToolsetIds,
    compactionCheckpoint: floor.compactionCheckpoint,
    historyFloorSeq: floor.historyFloorSeq
  }
}
