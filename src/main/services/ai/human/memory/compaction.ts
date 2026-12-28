import type {
  ChatMessageLogEntry,
  ChatMessageLogRecord,
  CompactionCheckpoint
} from '../../../../../shared/types'
import { isBackgroundTaskActive, isLogInput } from '../../../../../shared/workbench/backgroundTasks'
import type { AgentToolContext } from '../../run/toolPolicy'
import type { AiRunContext } from '../../types'
import type { RuntimeToolsetId } from '../types'
import { getToolsetAccess } from '../toolsets'
import { estimateTextTokens, truncateMiddle } from '../utils/tokenEstimate'
import { orderMessageLogBySeq, resolveHistoryFloor } from './transcript'

// No assistant response yet means the entire incoming batch is still pending.
// Annotations and terminal state changes never acknowledge an input.
function lastProgress(records: ChatMessageLogRecord[], floor: number) {
  return records.findLast(
    ({ seq, entry }) => seq > floor && (entry.kind === 'assistant' || entry.kind === 'tool')
  )
}

export function hasCompressibleCompactionHistory(records: ChatMessageLogRecord[]): boolean {
  return !!lastProgress(records, resolveHistoryFloor(records).historyFloorSeq)
}

type UserSnapshots = CompactionCheckpoint['retainedUserMessages']

function retainUsers(users: UserSnapshots, budget: number): UserSnapshots {
  const retained: UserSnapshots = []
  for (let i = users.length - 1; i >= 0 && budget > 0; i--) {
    const user = users[i]
    const cost = estimateTextTokens(user.content)
    retained.push(
      cost <= budget ? user : { ...user, content: truncateMiddle(user.content, budget) }
    )
    budget -= cost
  }
  return retained.reverse()
}

export function planCompaction(records: ChatMessageLogRecord[], userBudget: number) {
  const ordered = orderMessageLogBySeq(records)
  const { historyFloorSeq, compactionCheckpoint: previous } = resolveHistoryFloor(ordered)
  const progress = lastProgress(ordered, historyFloorSeq)
  if (!progress) return
  const users = [...(previous?.retainedUserMessages ?? [])]
  const entries: ChatMessageLogEntry[] = []
  let pendingInputCount = 0
  for (const { seq, entry, id } of ordered) {
    if (seq <= historyFloorSeq || entry.kind === 'annotation' || entry.kind === 'terminal_sessions')
      continue
    if (isLogInput(entry) && entry.context.displayOnly) continue
    if (seq > progress.seq) {
      pendingInputCount++
      continue
    }
    entries.push(entry)
    if (entry.kind === 'user')
      users.push({
        messageId: entry.messageId ?? id,
        content: entry.retainedContent ?? entry.content
      })
  }
  return {
    throughSeq: progress.seq,
    historyFloorSeq,
    previous,
    entries,
    pendingInputCount,
    retainedUserMessages: retainUsers(users, userBudget)
  }
}

type Result = Extract<ChatMessageLogEntry, { kind: 'tool' }>

// Match by call ID, even when parallel tools returned in a different order.
function lastCompleteBatch(entries: ChatMessageLogEntry[]): Result[] {
  const results = new Map<string, Result>()
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i]
    if (entry.kind === 'tool') results.set(entry.toolCallId, entry)
    if (entry.kind !== 'assistant') continue
    const calls = entry.toolCalls
    if (calls.length && calls.every(({ id }) => results.has(id)))
      return calls.map(({ id }) => results.get(id)!)
    results.clear()
  }
  return []
}

export function retainToolsets(
  ctx: AgentToolContext & Pick<AiRunContext, 'listAgents'>,
  loaded: RuntimeToolsetId[],
  entries: ChatMessageLogEntry[]
) {
  const { isLoadable, budget } = getToolsetAccess(ctx)
  const keep = new Set<string>()
  const used = new Set<string>()
  if (
    loaded.includes('subagent') &&
    ctx.listAgents().some((agent) => isBackgroundTaskActive(agent.status))
  )
    keep.add('subagent')
  for (const result of lastCompleteBatch(entries)) {
    used.add(result.toolName)
    const names = result.displayInput?.loadingSuccessfulNames
    if (result.toolName === 'load_toolset' && result.ok && Array.isArray(names)) {
      for (const name of names) if (typeof name === 'string') keep.add(name)
    }
  }
  return loaded.filter(
    (id) =>
      isLoadable(id) && (keep.has(id) || budget.getToolNames(id).some((name) => used.has(name)))
  )
}
