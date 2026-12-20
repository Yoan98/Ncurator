import { currentAiLog } from '../../../logging/AiPerformanceLog'
import type {
  ChatMessageLogStore,
  MessageLogScope
} from '../../../storage/domains/ChatMessageLogStore'
import type { AiTranscript } from '../../types'

export const createSqliteTranscript = (
  store: ChatMessageLogStore,
  scope: MessageLogScope,
  runId: string
): AiTranscript => ({
  append: async (entries, options) => {
    const records = await store.appendBatch({ ...scope, runId: options?.runId || runId, entries })
    for (const { entry, seq } of records) {
      if (entry.kind === 'terminal_sessions')
        currentAiLog()?.terminalState(seq, entry.content.match(/[a-f0-9-]{36}/g)?.length ?? 0)
    }
  },
  load: () => store.listForModel(scope.partnerId, scope.subagentId)
})
