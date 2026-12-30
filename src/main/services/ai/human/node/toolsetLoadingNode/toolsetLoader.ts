import type { StructuredToolInterface } from '@langchain/core/tools'
import type { AiRunContext } from '../../../types'
import type { AiToolFamilyId } from '../../tools/types'
import { TOOL_FAMILY_DEFINITIONS } from '../../tools'
import type { HumanRuntimeCache, RuntimeToolsetId } from '../../types'
import {
  getEffectiveLoadedToolsetIds,
  getToolsetAccess,
  getToolsetDefinition,
  loadableToolsets
} from '../../toolsets'

const ensureFamilyTools = (input: {
  cache: HumanRuntimeCache
  ctx: AiRunContext
  runId: string
  taskId: string
  familyId: AiToolFamilyId
}): StructuredToolInterface[] => {
  const cached = input.cache.familyToolsets[input.familyId]
  if (cached) return cached

  const built = TOOL_FAMILY_DEFINITIONS[input.familyId].buildTools({
    ctx: input.ctx,
    cache: input.cache,
    runId: input.runId,
    partnerId: input.ctx.partnerId,
    taskId: input.taskId
  })

  input.cache.familyToolsets[input.familyId] = built
  return built
}

export const ensureToolsetTools = (input: {
  cache: HumanRuntimeCache
  ctx: AiRunContext
  runId: string
  taskId: string
  toolsetId: RuntimeToolsetId
}): StructuredToolInterface[] => {
  if (input.toolsetId === 'agent-control') {
    const key = loadableToolsets(input.ctx).join(',')
    if (key !== input.cache.loadableToolsetKey) {
      delete input.cache.familyToolsets['agent-control']
      delete input.cache.toolsetTools['agent-control']
      input.cache.loadableToolsetKey = key
    }
  }
  const cached = input.cache.toolsetTools[input.toolsetId]
  if (cached) return cached

  const definition = getToolsetDefinition(input.toolsetId)
  const familyTools = ensureFamilyTools({
    cache: input.cache,
    ctx: input.ctx,
    runId: input.runId,
    taskId: input.taskId,
    familyId: definition.familyId
  })
  const toolsetToolNames = new Set(definition.toolNames)
  const built = familyTools.filter((tool) => toolsetToolNames.has(String(tool.name || '').trim()))
  input.cache.toolsetTools[input.toolsetId] = built
  return built
}

export const buildAvailableTools = (input: {
  cache: HumanRuntimeCache
  ctx: AiRunContext
  runId: string
  taskId: string
  loadedToolsetIds: RuntimeToolsetId[]
}): StructuredToolInterface[] => {
  const tools: StructuredToolInterface[] = []
  const seenNames = new Set<string>()
  const { budget } = getToolsetAccess(input.ctx)
  getEffectiveLoadedToolsetIds(input.loadedToolsetIds).forEach((toolsetId) => {
    const allowedNames = new Set(budget.getToolNames(toolsetId))
    if (!allowedNames.size) return
    for (const tool of ensureToolsetTools({
      cache: input.cache,
      ctx: input.ctx,
      runId: input.runId,
      taskId: input.taskId,
      toolsetId
    })) {
      const name = String(tool.name || '').trim()
      if (!allowedNames.has(name) || seenNames.has(name)) continue
      seenNames.add(name)
      tools.push(tool)
    }
  })
  return tools
}
