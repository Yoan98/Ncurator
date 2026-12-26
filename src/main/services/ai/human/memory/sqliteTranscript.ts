import { currentAiLog } from '../../../logging/AiPerformanceLog'
import {
  isModelRecord,
  type ChatMessageLogStore,
  type MessageLogScope
} from '../../../storage/domains/ChatMessageLogStore'
import type { ChatMessageLogRecord } from '../../../../../shared/types'
import type { AiTranscript } from '../../types'
import { resolveHistoryFloor } from './transcript'

export const createSqliteTranscript = (
  store: ChatMessageLogStore,
  scope: MessageLogScope,
  runId: string
): AiTranscript => {
  let window: ChatMessageLogRecord[] = []
  return {
    append: async (entries, options) => {
      const records = await store.appendBatch({ ...scope, runId: options?.runId || runId, entries })
      for (const { entry, seq } of records) {
        if (entry.kind === 'terminal_sessions')
          currentAiLog()?.terminalState(seq, entry.content.match(/[a-f0-9-]{36}/g)?.length ?? 0)
      }
    },
    load: async (purpose) => {
      // Read committed rows from every writer, including annotations and pending user input.
      const records = store.readWindow(scope, purpose === 'budget' ? window : [])
      // Keep the bookmark itself. It may precede the very first retained group.
      const { historyFloorSeq } = resolveHistoryFloor(records)
      window = records.filter((record) => record.seq >= historyFloorSeq)
      return (purpose === 'budget' ? window : records).filter(isModelRecord)
    }
  }
}
