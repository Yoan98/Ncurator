import { HUMAN_MAX_ACTIVE_TOOLS, HUMAN_TOOLSET_SOURCES, RUNTIME_TOOLSET_IDS } from './constants'
import { isToolAllowed } from '../run/toolPolicy'
import type { AiRunContext } from '../types'
import {
  RUNTIME_TOOL_CATALOG,
  RUNTIME_TOOL_NAMES,
  type RuntimeToolFamilyId,
  type RuntimeToolName
} from '../../../../shared/runtimeCapabilities'
import type { RuntimeToolsetId, ToolsetDefinition } from './types'

type RuntimeToolsetSource = (typeof HUMAN_TOOLSET_SOURCES)[number]

type RuntimeToolsetCatalogEntry = {
  familyId: RuntimeToolFamilyId
  source: RuntimeToolsetSource
  countsTowardToolBudget: boolean
  title: string
  description: string
}

export const RUNTIME_TOOLSET_CATALOG = {
  terminal: {
    familyId: 'terminal',
    source: 'builtin',
    countsTowardToolBudget: false,
    title: 'terminal',
    description:
      '在用户工作区执行命令、运行脚本、构建和测试，并可查找文件位置、中断终端会话；返回终端状态、增量输出、退出状态和文件产物。'
  },
  'text-file': {
    familyId: 'text-file',
    source: 'builtin',
    countsTowardToolBudget: false,
    title: 'text-file',
    description: '读取、搜索和修改代码、配置、Markdown、TXT 等 UTF-8 文本文件。'
  },
  'kb-retrieval': {
    familyId: 'kb',
    source: 'builtin',
    countsTowardToolBudget: false,
    title: 'kb-retrieval',
    description:
      '查询用户工作区域知识库的已索引文档或检索相关内容片段，并返回命中证据、来源文档与内容块信息。'
  },
  'computer-use': {
    familyId: 'computer-use',
    source: 'builtin',
    countsTowardToolBudget: false,
    title: 'computer-use',
    description: '查看和操作本机桌面应用。'
  },
  'web-browsing': {
    familyId: 'web',
    source: 'builtin',
    countsTowardToolBudget: false,
    title: 'web-browsing',
    description: '搜索公开网页、抓取网页正文，或操作内置浏览器。'
  },
  'docx-read': {
    familyId: 'docx',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'docx-read',
    description: '读取 Word 文档（.docx、.doc）时优先使用此工具组。'
  },
  'docx-write': {
    familyId: 'docx',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'docx-write',
    description: '创建或编辑 Word 文档（.docx）时必须使用此工具组。'
  },
  'pdf-read': {
    familyId: 'pdf',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'pdf-read',
    description: '读取 PDF 文件内容。'
  },
  'ppt-read': {
    familyId: 'ppt',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'ppt-read',
    description: '读取 PPT 演示文稿（.pptx）时优先使用此工具组。'
  },
  'ppt-write': {
    familyId: 'ppt',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'ppt-write',
    description: '创建或编辑 PPT 演示文稿（.pptx）时必须使用此工具组。'
  },
  'excel-read': {
    familyId: 'excel',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'excel-read',
    description: '读取 Excel 工作簿时优先使用此工具组。'
  },
  'excel-write': {
    familyId: 'excel',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'excel-write',
    description: '创建或编辑 Excel 工作簿（.xlsx）时必须使用此工具组。'
  },
  /* Restore this builtin entry to re-enable model image generation.
  'image-generation': {
    familyId: 'image-generation',
    source: 'builtin',
    countsTowardToolBudget: false,
    title: '模型生图',
    description: '使用生图模型创作图片，也可根据参考图生成修改后的图片。'
  },
  */
  'agent-control': {
    familyId: 'agent-control',
    source: 'builtin',
    countsTowardToolBudget: false,
    title: 'agent-control',
    description:
      '管理任务推进：加载工具组和 skill 说明、维护计划、调整长期记忆，并加载图片到主模型上下文。'
  },
  'skill-management': {
    familyId: 'skill-management',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'skill 管理',
    description: '查询和批量配置当前伙伴的 skill 启用状态。'
  },
  'scheduled-tasks': {
    familyId: 'scheduled-tasks',
    source: 'external',
    countsTowardToolBudget: true,
    title: 'scheduled-tasks',
    description: '读取、创建、修改和删除当前伙伴的定时任务。'
  }
} as const satisfies Partial<Record<RuntimeToolsetId, RuntimeToolsetCatalogEntry>>

const registeredToolsetIds = RUNTIME_TOOLSET_IDS.filter(
  (toolsetId): toolsetId is keyof typeof RUNTIME_TOOLSET_CATALOG =>
    Object.hasOwn(RUNTIME_TOOLSET_CATALOG, toolsetId)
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
    const definition = RUNTIME_TOOLSET_CATALOG[toolsetId]
    return [
      toolsetId,
      {
        toolsetId,
        familyId: definition.familyId,
        source: definition.source,
        countsTowardToolBudget: definition.countsTowardToolBudget,
        title: definition.title,
        description: definition.description,
        toolNames: listRuntimeToolNamesForToolset(toolsetId)
      }
    ]
  })
) as Partial<Record<RuntimeToolsetId, ToolsetDefinition>>

export const hasToolsetDefinition = (toolsetId: string): toolsetId is RuntimeToolsetId =>
  Object.hasOwn(RUNTIME_TOOLSET_CATALOG, toolsetId)

export const isBuiltinToolsetId = (toolsetId: string): toolsetId is RuntimeToolsetId =>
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

export const getToolsetAccess = (ctx: Pick<AiRunContext, 'isSubagent'>) => {
  const getToolNames = (id: RuntimeToolsetId) =>
    getToolsetDefinition(id).toolNames.filter((name) => isToolAllowed(ctx, name))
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

const renderToolsetLine = (toolsetName: string, description: string, toolCount: number): string =>
  `- ${toolsetName}（${toolCount} 个工具）：${description}`

export const renderToolsetCatalog = (): string => {
  const builtin = listBuiltinToolsetDefinitions()
  const external = listExternalToolsetDefinitions()
  return `
<工具组目录>
toolset 是预注册的工具组，目录中每项以稳定名称开头。内置工具组始终可用；外部工具组通过 load_toolset 的 toolsetNames 参数按目录中的名称加载后才能使用。当前最多同时激活 ${HUMAN_MAX_ACTIVE_TOOLS} 个工具，加载新工具组超出上限时系统按最早加载顺序淘汰旧的外部工具组。

始终可用的内置工具组：
${builtin.map((toolset) => renderToolsetLine(toolset.toolsetId, toolset.description, toolset.toolNames.length)).join('\n')}

需要先加载才能使用的外部工具组：
${external.map((toolset) => renderToolsetLine(toolset.toolsetId, toolset.description, toolset.toolNames.length)).join('\n')}
</工具组目录>
`.trim()
}
