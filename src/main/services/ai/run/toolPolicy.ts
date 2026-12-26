import type { AiRunContext } from '../types'

import {
  RUNTIME_TOOL_CATALOG,
  resolveRuntimeToolName
} from '../../../../shared/runtimeCapabilities'

type AgentToolContext = Pick<AiRunContext, 'isSubagent' | 'sideChat'>
export const isToolAllowed = (ctx: AgentToolContext, toolName: string): boolean => {
  const name = resolveRuntimeToolName(toolName)
  return (
    !!name &&
    !(ctx.sideChat && (name === 'read_chat_history' || name === 'memory')) &&
    (!ctx.isSubagent || RUNTIME_TOOL_CATALOG[name].subagent)
  )
}
export const assertToolAllowed = (ctx: AgentToolContext, toolName: string): void => {
  if (!isToolAllowed(ctx, toolName))
    throw new SubagentBlockedError(`子任务不能使用 ${toolName}，请交回主伙伴`)
}
export class SubagentBlockedError extends Error {}
