import type { ChatMessageLogRecord } from './types'

/**
 * 与 Main `resolveHistoryFloor` 对齐：取伙伴 log 中最新
 * `compaction_checkpoint.throughSeq` 作为有效上下文下界。
 */
export const resolveMessageLogHistoryFloorSeq = (
  records: readonly Pick<ChatMessageLogRecord, 'seq' | 'entry'>[]
): number => {
  const ordered = [...records].sort((left, right) => left.seq - right.seq)
  for (let index = ordered.length - 1; index >= 0; index -= 1) {
    const entry = ordered[index]!.entry
    if (entry.kind === 'annotation' && entry.eventType === 'compaction_checkpoint') {
      return entry.payload.throughSeq
    }
  }
  return -1
}

/** 压缩后仍会进入下次 brain 请求的上下文里是否含图片（tool.images）。 */
export const hasEffectiveImageContextInMessageLog = (
  records: readonly Pick<ChatMessageLogRecord, 'seq' | 'entry'>[]
): boolean => {
  const historyFloorSeq = resolveMessageLogHistoryFloorSeq(records)
  return records.some((record) => {
    if (record.seq <= historyFloorSeq) return false
    if (record.entry.kind !== 'tool') return false
    return Array.isArray(record.entry.images) && record.entry.images.length > 0
  })
}
