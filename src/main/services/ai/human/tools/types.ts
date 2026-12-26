import type { StructuredToolInterface } from '@langchain/core/tools'
import type { JsonObject, JsonValue } from '../../../../../shared/types'
import type {
  RuntimeToolName,
  RUNTIME_TOOL_CATALOG
} from '../../../../../shared/runtimeCapabilities'
import type { AiRunContext } from '../../types'
import type { z } from 'zod/v4'
import { AI_TOOL_FAMILY_IDS } from '../constants'
import type { HumanRuntimeCache } from '../types'

export type AiToolFamilyId = (typeof AI_TOOL_FAMILY_IDS)[number]

export type ToolFamilyBuildInput = {
  ctx: AiRunContext
  cache: HumanRuntimeCache
  runId: string
  partnerId: string
  taskId: string
}

export type ToolFamilyBuilder = (input: ToolFamilyBuildInput) => StructuredToolInterface[]

export type ToolFamilyDefinition = {
  familyId: AiToolFamilyId
  buildTools: ToolFamilyBuilder
}

export type ModelResultRendererInput = {
  toolName: string
  args: JsonObject
  data: JsonValue | undefined
}

export type ModelResultRenderer = (input: ModelResultRendererInput) => string

export type ModelResultSpec = {
  renderSuccess: (
    input: ModelResultRendererInput
  ) => string | { content: string; protectedSuffixLength: number }
  renderError?: ModelResultRenderer
}

export type CapabilityActivityStatus = 'started' | 'completed' | 'failed'

export type CapabilityActivityInput = {
  actionType: string
  status: CapabilityActivityStatus
  summary: string
}

export type WorkspaceCapabilityBuildInput<TContext = AiRunContext> = {
  ctx: TContext
  cache: HumanRuntimeCache
  runId: string
  partnerId: string
  taskId: string
  workspaceRootPath: string
  emitActivity: (input: CapabilityActivityInput) => void
}

export type ToolSchemaContext = Pick<AiRunContext, 'platform' | 'isSubagent' | 'sideChat'>

export type ToolSpec = {
  description: string
  inputSchema: z.ZodObject | ((ctx: ToolSchemaContext) => z.ZodObject)
  supportsParallel?: boolean
  modelResult: ModelResultSpec
}

// 每个领域只能定义目录中属于自己的工具，漏写或重复归属在编译期报错。
export type FamilyToolSpecs<F extends AiToolFamilyId> = {
  [N in RuntimeToolName as (typeof RUNTIME_TOOL_CATALOG)[N]['familyId'] extends F
    ? N
    : never]: ToolSpec
}
