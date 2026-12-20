import type { AiApprovalBatchDecision, AiApprovalBatchItem, ChatMessageLogRecord } from '../types'

export type ApprovalReviewAction = 'approve' | 'reject' | 'guide'

export type AssistantApprovalReview = {
  computerUse?: AiApprovalBatchItem['computerUse']
  remember?: true
  toolCallId: string
  toolName: string
  command: string
  workdir?: string
  description?: string
  action: ApprovalReviewAction
  message?: string
}

export function reviewsForCall(
  reviews: readonly AssistantApprovalReview[],
  callId: string,
  toolName?: string
): AssistantApprovalReview[] {
  if (
    toolName !== 'terminal_run' &&
    toolName !== 'terminal_write_stdin' &&
    toolName !== 'cua_run_code'
  )
    return []
  return reviews.filter((review) => review.toolCallId === callId && review.toolName === toolName)
}

export function approvalDecisions(
  items: readonly AiApprovalBatchItem[],
  decisions: readonly AiApprovalBatchDecision[]
): AssistantApprovalReview[] {
  const byId = new Map(decisions.map((d) => [d.itemId, d]))
  return items.flatMap((item) => {
    const decision = byId.get(item.itemId)
    if (!decision) return []
    return [
      {
        toolCallId: item.originToolCallId ?? item.itemId,
        toolName: item.toolName,
        command: item.command,
        workdir: item.workdir,
        description: item.description,
        computerUse: item.computerUse,
        remember: decision.remember,
        action: decision.action,
        message: decision.message?.trim() || undefined
      }
    ]
  })
}

export const projectApprovalReviews = (input: {
  records: readonly Pick<ChatMessageLogRecord, 'entry'>[]
}): AssistantApprovalReview[] => {
  const reviews: AssistantApprovalReview[] = []
  const requests = new Map<string, AiApprovalBatchItem[]>()
  for (const record of input.records) {
    const entry = record.entry
    if (entry.kind !== 'annotation') continue
    // Terminal reviews have a separate resolved record. Only join computer consent by batch.
    if (entry.eventType === 'approval_requested' && !entry.payload.source) {
      const items = entry.payload.items.filter((item) => item.computerUse)
      if (items.length) requests.set(entry.payload.batchId, items)
    }
    if (entry.eventType === 'approval_decided' && !entry.payload.source) {
      const items = requests.get(entry.payload.batchId)
      if (items) reviews.push(...approvalDecisions(items, entry.payload.decisions))
      requests.delete(entry.payload.batchId)
    }
    if (entry.eventType !== 'approval_batch_resolved') continue
    for (const item of entry.payload.items) {
      reviews.push({
        toolCallId: item.toolCallId,
        toolName: item.toolName,
        command: item.command,
        workdir: item.workdir,
        description: item.description,
        action: item.action,
        message: item.message
      })
    }
  }
  return reviews
}
