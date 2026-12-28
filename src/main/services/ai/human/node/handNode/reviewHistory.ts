import { isLogInput } from '../../../../../../shared/workbench/backgroundTasks'
import type { ChatMessageLogRecord } from '../../../../../../shared/types'
import { orderMessageLogBySeq, resolveHistoryFloor } from '../../memory/transcript'
import { estimateTextTokens, takeTokenPrefix } from '../../utils/tokenEstimate'

type RecordKind = 'authorization' | 'message' | 'tool'
const limits = { message: 6000, tool: 4000, entry: 3000, toolEntry: 500, otherCount: 40 }

// No semantic retrieval. Authorization comes only from user inputs and human decisions.
export function buildReviewHistory(
  records: ChatMessageLogRecord[],
  pendingIds: Set<string>,
  currentUserId?: string
) {
  const ordered = orderMessageLogBySeq(records)
  const { historyFloorSeq, compactionCheckpoint } = resolveHistoryFloor(ordered)
  const lines: Array<{ kind: RecordKind; text: string }> = []
  let omitted = 0,
    shortened = 0
  let currentSource: string | undefined
  const push = (kind: RecordKind, source: string, body: string) => {
    if (body.trim()) lines.push({ kind, text: JSON.stringify([source, body]) })
  }
  if (compactionCheckpoint) push('message', '压缩摘要，仅作背景', compactionCheckpoint.summary)
  for (const { seq, entry } of ordered) {
    if (currentUserId && isLogInput(entry) && entry.messageId === currentUserId) {
      currentSource = entry.context.source
      continue
    }
    if (seq <= historyFloorSeq) continue
    if (entry.kind === 'user' && !entry.context.displayOnly) {
      push('authorization', entry.context.source ? '问题与用户回复' : '用户', entry.input)
    } else if (entry.kind === 'annotation' && entry.eventType === 'approval_batch_resolved') {
      for (const item of entry.payload.items) {
        push(
          'authorization',
          '用户审批，仅限当时操作',
          JSON.stringify({ command: item.command, action: item.action, message: item.message })
        )
      }
    } else if (entry.kind === 'assistant') {
      // Assistant rows with calls carry internal process text in this harness.
      if (!entry.toolCalls.length) push('message', '助手', entry.content)
      for (const call of entry.toolCalls) {
        if (!pendingIds.has(call.id))
          push('tool', '调用 ' + call.id + ' ' + call.name, JSON.stringify(call.args))
      }
    } else if (entry.kind === 'tool' && !pendingIds.has(entry.toolCallId)) {
      push('tool', '结果 ' + entry.toolCallId + ' ' + entry.toolName, entry.content)
    }
  }
  const retained = new Map<number, string>()
  let toolCount = 0,
    otherCount = 0
  const budget = { message: limits.message, tool: limits.tool }
  for (const priority of [true, false]) {
    for (let i = lines.length - 1; i >= 0; i--) {
      const { kind, text } = lines[i]
      if ((kind === 'authorization') !== priority) continue
      const bucket = kind === 'tool' ? 'tool' : 'message'
      if ((!priority && otherCount >= limits.otherCount) || budget[bucket] < 16) {
        omitted++
        continue
      }
      const cap = Math.min(budget[bucket], kind === 'tool' ? limits.toolEntry : limits.entry)
      let line = text
      if (estimateTextTokens(text + '\n') > cap) {
        const marker = '…[已截断]'
        const available = cap - estimateTextTokens(marker + '\n')
        if (available <= 0) {
          omitted++
          continue
        }
        line = takeTokenPrefix(text, available) + marker
        shortened++
      }
      budget[bucket] -= estimateTextTokens(line + '\n')
      retained.set(i, line)
      if (!priority) otherCount++
      if (kind === 'tool') toolCount++
    }
  }
  const history = lines.flatMap((_, i) => (retained.has(i) ? [retained.get(i)!] : [])).join('\n')
  return {
    history,
    currentSource,
    stats: {
      omitted,
      shortened,
      toolCount,
      messageCount: retained.size - toolCount,
      historyTokens: estimateTextTokens(history)
    }
  }
}
