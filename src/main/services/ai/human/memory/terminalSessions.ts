import type { AiRunContext } from '../../types'
import type { HumanRuntimeCache } from '../types'
import {
  terminalSessionManager,
  type TerminalSessionManager
} from '../tools/terminal/TerminalSessionManager'
import { appendLogEntriesToCache } from './conversationLogMessages'

// Compare only against the retained window. A checkpoint, restart or rolled-back
// turn must never resurrect a process from history or rewrite a previous prefix.
export async function appendTerminalSessions(
  ctx: Pick<AiRunContext, 'partnerId' | 'isSubagent' | 'runId' | 'appendMessageLog'>,
  cache: HumanRuntimeCache,
  manager: Pick<TerminalSessionManager, 'list'> = terminalSessionManager
) {
  if (cache.conversationProjection?.pendingToolCallIds.size) return
  const sessions = manager.list({ chatSessionId: ctx.isSubagent ? ctx.runId : ctx.partnerId })
  const last = cache.messages?.findLast(
    (message) => message.additional_kwargs.ncurator_terminal_sessions === true
  )
  if (!last && !sessions.length) return
  const lines: string[] = []
  for (const state of ['running', 'exited'] as const) {
    const ids = sessions
      .filter((s) => (s.status === 'exited') === (state === 'exited'))
      .map((s) => s.terminalId)
    if (ids.length) lines.push(state + ': ' + ids.join(' '))
  }
  const content =
    '<terminal_sessions>' + (lines.length ? lines.join('\n') : 'none') + '</terminal_sessions>'
  if (last?.content === content) return
  const entry = { kind: 'terminal_sessions' as const, content }
  await ctx.appendMessageLog([entry])
  appendLogEntriesToCache(cache, [entry])
}
