import { HUMAN_MAX_ACTIVE_TOOLS } from './constants'
import { isToolAllowed, type AgentToolContext } from '../run/toolPolicy'

import {
  RUNTIME_TOOL_CATALOG,
  RUNTIME_TOOL_NAMES,
  type RuntimeToolFamilyId,
  type RuntimeToolName
} from '../../../../shared/runtimeCapabilities'
import type { AiRunContext } from '../types'
import type { RuntimeToolsetId } from './types'

type ToolPreferences = ReturnType<NonNullable<AgentToolContext['getToolPreferences']>>
type ToolsetEntry =
  | { source: 'builtin' }
  | {
      source: 'external'
      description: string
      preference?: keyof ToolPreferences
      availableInDesktop?: boolean
    }

type ToolsetDefinition = ToolsetEntry & {
  toolsetId: RuntimeToolsetId
  familyId: RuntimeToolFamilyId
  toolNames: string[]
}

// 常驻能力的说明由各工具提供；数组顺序决定目录展示顺序。
export const RUNTIME_TOOLSET_CATALOG = {
  terminal: { source: 'builtin' },
  'text-file': { source: 'builtin' },
  web: { source: 'builtin' },
  'agent-control': { source: 'builtin' },
  'kb-retrieval': {
    source: 'external',
    description:
      '检索知识库中已索引的大量 Word、Excel、PPT、PDF 等办公文档，定位原文并跨文档汇总，避免逐个读取文件。'
  },
  'computer-use': {
    source: 'external',
    preference: 'allowAiComputerUse',
    description: '查看和操作本机桌面应用，查询电脑操作 API。'
  },
  'image-generation': {
    source: 'external',
    availableInDesktop: false,
    preference: 'imageGenerationEnabled',
    description: '使用生图模型创作图片，也可根据参考图生成修改后的图片。'
  },
  subagent: {
    source: 'external',
    description:
      '当任务可拆分为多个能独立推进的部分，且并行处理能明显提高效率时，主动委托子 Agent 分工协作。支持查询和续接已有子 Agent。'
  },
  'scheduled-tasks': {
    source: 'external',
    description: '读取、创建、修改和删除当前伙伴的定时任务。'
  },
  'skill-management': {
    source: 'external',
    description: '查询和批量配置当前伙伴的 skill 启用状态。'
  },
  'chat-history': { source: 'external', description: '回查当前伙伴以往的对话原文。' }
} as const satisfies Record<RuntimeToolsetId, ToolsetEntry>

const registeredToolsetIds = (Object.keys(RUNTIME_TOOLSET_CATALOG) as RuntimeToolsetId[]).filter(
  (toolsetId) => {
    const entry: ToolsetEntry = RUNTIME_TOOLSET_CATALOG[toolsetId]
    return entry.source === 'builtin' || entry.availableInDesktop !== false
  }
)

export const BUILTIN_RUNTIME_TOOLSET_IDS = registeredToolsetIds.filter(
  (toolsetId) => RUNTIME_TOOLSET_CATALOG[toolsetId].source === 'builtin'
)

export const EXTERNAL_RUNTIME_TOOLSET_IDS = registeredToolsetIds.filter(
  (toolsetId) => RUNTIME_TOOLSET_CATALOG[toolsetId].source === 'external'
)

export function listRuntimeToolNamesForToolset(toolsetId: RuntimeToolsetId): RuntimeToolName[] {
  return RUNTIME_TOOL_NAMES.filter(
    (toolName) => toolsetId === RUNTIME_TOOL_CATALOG[toolName].toolsetId
  )
}

export const TOOLSET_DEFINITIONS = Object.fromEntries(
  registeredToolsetIds.map((toolsetId) => {
    const toolNames = listRuntimeToolNamesForToolset(toolsetId)
    const families = new Set(toolNames.map((name) => RUNTIME_TOOL_CATALOG[name].familyId))
    if (families.size !== 1) throw new Error(`工具组 ${toolsetId} 必须对应一个执行领域`)
    const [familyId] = families
    return [toolsetId, { ...RUNTIME_TOOLSET_CATALOG[toolsetId], toolsetId, familyId, toolNames }]
  })
) as Partial<Record<RuntimeToolsetId, ToolsetDefinition>>

const hasToolsetDefinition = (toolsetId: string): toolsetId is RuntimeToolsetId =>
  Object.hasOwn(TOOLSET_DEFINITIONS, toolsetId)

const isBuiltinToolsetId = (toolsetId: string): toolsetId is RuntimeToolsetId =>
  BUILTIN_RUNTIME_TOOLSET_IDS.includes(toolsetId as (typeof BUILTIN_RUNTIME_TOOLSET_IDS)[number])

export const assertExternalLoadedToolsetIds = (loadedToolsetIds: RuntimeToolsetId[]): void => {
  const invalidBuiltinToolsetIds = loadedToolsetIds.filter((toolsetId) =>
    isBuiltinToolsetId(toolsetId)
  )
  if (invalidBuiltinToolsetIds.length === 0) return

  throw new Error(
    `loadedToolsetIds 只允许 external toolset，检测到 builtin toolset=[${invalidBuiltinToolsetIds.join(', ')}]。`
  )
}

export const getToolsetDefinition = (toolsetId: RuntimeToolsetId): ToolsetDefinition => {
  const definition = TOOLSET_DEFINITIONS[toolsetId]
  if (!definition) {
    throw new Error(`missing runtime toolset definition for ${toolsetId}`)
  }
  return {
    ...definition,
    toolNames: [...definition.toolNames]
  }
}

export const listBuiltinToolsetDefinitions = (): ToolsetDefinition[] =>
  BUILTIN_RUNTIME_TOOLSET_IDS.map((toolsetId) => getToolsetDefinition(toolsetId))

export const listExternalToolsetDefinitions = (): ToolsetDefinition[] =>
  EXTERNAL_RUNTIME_TOOLSET_IDS.map((toolsetId) => getToolsetDefinition(toolsetId))

export const getToolsetAccess = (ctx: AgentToolContext) => {
  const preferences = ctx.getToolPreferences?.()
  const getToolNames = (id: RuntimeToolsetId) => {
    const definition = TOOLSET_DEFINITIONS[id]
    if (!definition) return []
    if (
      definition.source === 'external' &&
      definition.preference &&
      !preferences?.[definition.preference]
    ) {
      return []
    }
    return definition.toolNames.filter((name) => isToolAllowed(ctx, name))
  }
  const isAvailable = (id: string): id is RuntimeToolsetId =>
    hasToolsetDefinition(id) && getToolNames(id).length > 0
  const isLoadable = (id: string): id is RuntimeToolsetId =>
    isAvailable(id) && !isBuiltinToolsetId(id)
  return {
    isAvailable,
    isLoadable,
    budget: { baseToolNames: BUILTIN_RUNTIME_TOOLSET_IDS.flatMap(getToolNames), getToolNames }
  }
}

export function snapshotToolPreferences(ctx: AiRunContext): AiRunContext {
  const preferences = ctx.getToolPreferences?.()
  return preferences ? { ...ctx, getToolPreferences: () => preferences } : ctx
}

export const getEffectiveLoadedToolsetIds = (
  loadedToolsetIds: RuntimeToolsetId[]
): RuntimeToolsetId[] => {
  const seen = new Set<RuntimeToolsetId>()
  const ordered = [...BUILTIN_RUNTIME_TOOLSET_IDS, ...loadedToolsetIds]

  return ordered.filter((toolsetId) => {
    if (!hasToolsetDefinition(toolsetId) || seen.has(toolsetId)) return false
    seen.add(toolsetId)
    return true
  })
}

export const findEffectiveToolsetIdByToolName = (input: {
  toolName: string
  loadedToolsetIds: RuntimeToolsetId[]
}): RuntimeToolsetId | undefined => {
  const target = String(input.toolName || '').trim()
  return getEffectiveLoadedToolsetIds(input.loadedToolsetIds).find((toolsetId) =>
    getToolsetDefinition(toolsetId).toolNames.includes(target)
  )
}

export const loadableToolsets = (ctx: AgentToolContext) =>
  EXTERNAL_RUNTIME_TOOLSET_IDS.filter(getToolsetAccess(ctx).isLoadable)

export const renderToolsetCatalog = (ctx: AgentToolContext): string => {
  const { budget, isLoadable } = getToolsetAccess(ctx)
  const render = (id: RuntimeToolsetId) => {
    const count = budget.getToolNames(id).length
    const group = getToolsetDefinition(id)
    return count && group.source === 'external'
      ? [`- ${id}（${count} 个工具）：${group.description}`]
      : []
  }
  const external = EXTERNAL_RUNTIME_TOOLSET_IDS.filter(isLoadable)
  if (!external.length) return ''
  return [
    '<工具组目录>',
    `用 load_toolset 按名称加载以下工具组。最多同时使用 ${HUMAN_MAX_ACTIVE_TOOLS} 个工具，超限时优先移出最早加载且本次未请求的按需组。`,
    ...external.flatMap(render),
    '</工具组目录>'
  ].join('\n')
}
