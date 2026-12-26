import { terminalToolSpecs } from './terminal/toolSpecs'
import { textFileToolSpecs } from './textFile/toolSpecs'
import { kbToolSpecs } from './kb/toolSpecs'
import { webToolSpecs } from './web/toolSpecs'
import { browserToolSpecs } from './browser/toolSpecs'
import { computerUseToolSpecs } from './computerUse/toolSpecs'
import { imageGenerationToolSpecs } from './imageGeneration/toolSpecs'
import { agentControlToolSpecs } from './agentControl/toolSpecs'
import { subagentToolSpecs } from './subagent/toolSpecs'
import { scheduledTasksToolSpecs } from './scheduledTasks/toolSpecs'
import { chatHistoryToolSpecs } from './chatHistory/toolSpecs'
import { skillManagementToolSpecs } from './skillManagement/toolSpecs'
import {
  RUNTIME_TOOL_CATALOG,
  RUNTIME_TOOL_NAMES,
  resolveRuntimeToolName,
  type RuntimeToolName
} from '../../../../../shared/runtimeCapabilities'
import type { AiToolFamilyId, ToolSpec, ToolSchemaContext } from './types'

export const TOOL_SPECS = {
  ...terminalToolSpecs,
  ...textFileToolSpecs,
  ...kbToolSpecs,
  ...webToolSpecs,
  ...browserToolSpecs,
  ...computerUseToolSpecs,
  ...imageGenerationToolSpecs,
  ...subagentToolSpecs,
  ...agentControlToolSpecs,
  ...scheduledTasksToolSpecs,
  ...chatHistoryToolSpecs,
  ...skillManagementToolSpecs
} as const satisfies Record<RuntimeToolName, ToolSpec>

export function getToolSpec<N extends RuntimeToolName>(name: N): (typeof TOOL_SPECS)[N]
export function getToolSpec(name: string): ToolSpec | undefined
export function getToolSpec(name: string): ToolSpec | undefined {
  const key = resolveRuntimeToolName(name)
  return key && TOOL_SPECS[key]
}

export function resolveToolSchema(spec: ToolSpec, ctx?: ToolSchemaContext) {
  if (typeof spec.inputSchema !== 'function') return spec.inputSchema
  if (!ctx) throw new Error('动态工具参数缺少运行上下文')
  return spec.inputSchema(ctx)
}

export const listToolNamesByFamily = (familyId: AiToolFamilyId): string[] =>
  RUNTIME_TOOL_NAMES.filter((name) => RUNTIME_TOOL_CATALOG[name].familyId === familyId)
