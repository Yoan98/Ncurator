import type { AiRunContext } from '../types'

import {
  RUNTIME_TOOL_CATALOG,
  resolveRuntimeToolName
} from '../../../../shared/runtimeCapabilities'

export type AgentToolContext = Pick<AiRunContext, 'isSubagent' | 'sideChat'> &
  Partial<Pick<AiRunContext, 'partnerId' | 'partnerOwnerId' | 'partnerMemory' | 'getToolPreferences'>>
export const isToolAllowed = (ctx: AgentToolContext, toolName: string): boolean => {
  const name = resolveRuntimeToolName(toolName)
  return (
    !!name &&
    (name !== 'memory' ||
      !!(ctx.partnerId && ctx.partnerMemory?.get(ctx.partnerOwnerId ?? ctx.partnerId).enabled)) &&
    !(ctx.sideChat && name === 'read_chat_history') &&
    (!ctx.isSubagent || RUNTIME_TOOL_CATALOG[name].subagent)
  )
}
export const assertToolAllowed = (ctx: AgentToolContext, toolName: string): void => {
  if (isToolAllowed(ctx, toolName)) return
  if (!ctx.isSubagent) throw new Error(`当前不可使用工具 ${toolName}`)
  throw new SubagentBlockedError(`子任务不能使用 ${toolName}，请交回主伙伴`)
}
export class SubagentBlockedError extends Error {}
