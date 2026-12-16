import type { AiFileChangeRecord, ChatMessage } from '../../../../shared/types'
import {
  isTaskReceipt,
  isUserAuthoredMessage,
  type BackgroundTask
} from '../../../../shared/workbench/backgroundTasks'
import type { AssistantProcessThought, AssistantTurnViewModel, WorkbenchResourceTab } from './types'
import { getAssistantAnswerMarkdown } from './utils'

/** Allocate within the partner's open tabs, independent of task status and update order. */
export function terminalTabNumber(tabs: readonly WorkbenchResourceTab[], taskId: string): number {
  let highest = 0
  for (const { state } of tabs) {
    if (state.kind !== 'background_task' || !state.terminalNumber) continue
    if (state.taskId === taskId) return state.terminalNumber
    highest = Math.max(highest, state.terminalNumber)
  }
  return highest + 1
}

export function indexTerminalTasks(tasks: BackgroundTask[]) {
  const runs = new Map<string, Map<string, BackgroundTask>>()
  for (const task of tasks) {
    if (task.kind !== 'terminal' || !task.toolCallId) continue
    const calls = runs.get(task.runId) ?? new Map<string, BackgroundTask>()
    calls.set(task.toolCallId, task)
    runs.set(task.runId, calls)
  }
  return runs
}

type ConversationProcess = {
  id: string
  firstId: string
  lastId: string
  startedAt: number
  finishedAt?: number
  retained: Set<AssistantProcessThought>
}

type ContextCursor = { previous?: AssistantProcessThought; needsNext?: boolean }

// A formal answer already supplies context on its side of a follow-up.
// Only keep adjacent visible thought text, never a tool or a generated summary.
function retainContext(
  group: ConversationProcess,
  cursor: ContextCursor,
  turn: AssistantTurnViewModel,
  inputs: ChatMessage[]
): void {
  if (!inputs.length && !cursor.needsNext) {
    cursor.previous = getAssistantAnswerMarkdown(turn).trim()
      ? undefined
      : (turn.processThoughts.findLast((thought) => thought.text.trim()) ?? cursor.previous)
    return
  }
  const entries = [
    ...turn.processThoughts
      .filter((thought) => thought.text.trim())
      .map((thought) => ({
        at: thought.createdAt,
        thought
      })),
    ...inputs.map((input) => ({
      at: input.processAnchor?.at ?? input.timestamp,
      thought: undefined
    }))
  ].sort((left, right) => left.at - right.at)

  for (const { thought } of entries) {
    if (thought) {
      if (cursor.needsNext) group.retained.add(thought)
      cursor.needsNext = false
      cursor.previous = thought
    } else {
      if (cursor.previous) group.retained.add(cursor.previous)
      cursor.needsNext = true
    }
  }
  if (getAssistantAnswerMarkdown(turn).trim()) {
    cursor.previous = undefined
    cursor.needsNext = false
  }
}

export function projectConversationProcesses(
  messages: ChatMessage[],
  turns: Record<string, AssistantTurnViewModel>,
  tasks?: ReadonlyMap<string, Pick<BackgroundTask, 'ownerRunId'>>
) {
  const inputs = new Map<string, ChatMessage[]>()
  const anchored = new Set<string>()
  const groups = new Map<string, ConversationProcess>()
  const byMessage = new Map<string, ConversationProcess>()
  const cursors = new Map<string, ContextCursor>()

  // Keep mixed batches in log order. Moving a receipt into the following
  // assistant turn must never move it past a real reply in the same batch.
  const runsWithUserInput = new Set(
    messages
      .filter((item) => isUserAuthoredMessage(item) && !item.processAnchor)
      .map((item) => item.runId)
  )
  for (const item of messages) {
    if (item.role !== 'user') continue
    // An idle wake-up starts a new process with the receipt as its first input.
    const wakeUp =
      isTaskReceipt(item) &&
      !item.pending &&
      item.runId === item.conversationRunId &&
      !runsWithUserInput.has(item.runId)
    const runId = item.processAnchor?.runId ?? (wakeUp ? item.runId : undefined)
    if (!runId) continue
    const siblings = inputs.get(runId) ?? []
    siblings.push(item)
    inputs.set(runId, siblings)
  }

  for (const item of messages) {
    if (item.role !== 'assistant') {
      // Messages sent during a formal answer follow it, outside the process timeline.
      if (isUserAuthoredMessage(item) && !item.processAnchor && item.conversationRunId) {
        const cursor = cursors.get(item.conversationRunId)
        if (cursor) cursor.needsNext = true
      }
      continue
    }
    const turn = turns[item.id]
    if (!turn?.startedAt) continue
    const runId = turn.runId || item.runId || item.id
    const id = item.conversationRunId || runId
    const group: ConversationProcess = groups.get(id) ?? {
      id,
      firstId: item.id,
      lastId: item.id,
      startedAt: turn.startedAt,
      retained: new Set()
    }
    // Only the last segment can end the conversation. An earlier segment's
    // completion may arrive before the next run_started event.
    group.lastId = item.id
    group.finishedAt = turn.runFinished && !turn.continuing ? turn.finishedAt : undefined
    groups.set(id, group)
    byMessage.set(item.id, group)

    const inserts = inputs.get(runId) ?? []
    for (const input of inserts) anchored.add(input.id)
    const cursor = cursors.get(id) ?? {}
    retainContext(group, cursor, turn, inserts.filter(isUserAuthoredMessage))
    cursors.set(id, cursor)
  }
  // Unanchored receipts keep their arrival position. Only idle, context-only
  // records lack a receiving process and need the original task owner.
  function receiptGroup(item: ChatMessage, task?: Pick<BackgroundTask, 'ownerRunId'>) {
    const receiving = item.conversationRunId ? groups.get(item.conversationRunId) : undefined
    return receiving ?? (task && groups.get(task.ownerRunId))
  }
  // A manual stop while idle has no receiving run. Attach it to its owner's last
  // process, even if a different conversation is now at the bottom of the chat.
  for (const item of messages) {
    if (
      item.inputSource !== 'termination' ||
      !item.inputTaskId ||
      anchored.has(item.id) ||
      item.pending
    )
      continue
    const owner = tasks?.get(item.inputTaskId)
    if (!owner || (item.conversationRunId && groups.has(item.conversationRunId))) continue
    const last = groups.get(owner.ownerRunId)?.lastId
    const runId = last && turns[last]?.runId
    if (!runId) continue
    const siblings = inputs.get(runId) ?? []
    siblings.push(item)
    inputs.set(runId, siblings)
    anchored.add(item.id)
  }
  return { byMessage, inputs, anchored, receiptGroup }
}

export function conversationProcessState(
  group: ConversationProcess,
  expanded: Record<string, boolean>
) {
  const running = group.finishedAt === undefined
  const key = group.id + (running ? ':running' : ':finished')
  return { key, expanded: expanded[key] ?? running }
}

export function groupConversationChanges(records: AiFileChangeRecord[]) {
  // The file session uses the first run's ID for all continuation writes.
  const groups = new Map<string, Map<string, AiFileChangeRecord>>()
  for (const record of records) {
    const files = groups.get(record.runId) ?? new Map<string, AiFileChangeRecord>()
    const key = record.path || record.id
    const previous = files.get(key)
    if (!previous || previous.updatedAt < record.updatedAt) files.set(key, record)
    groups.set(record.runId, files)
  }
  return new Map(
    Array.from(groups, ([id, files]) => [
      id,
      [...files.values()].sort((a, b) => b.updatedAt - a.updatedAt)
    ])
  )
}
