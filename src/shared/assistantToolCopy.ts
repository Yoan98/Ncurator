import type { IpcJsonObject, IpcJsonValue, RuntimeToolsetId, JsonValue, JsonObject } from './types'
import { getRuntimeToolsetDisplayName, type RuntimeToolName } from './runtimeCapabilities'
import type {
  AssistantExecutionStatus,
  AssistantExecutionTextSegment,
  AssistantExecutionIconKind
} from './assistantExecutionSummary'

const text = (
  value: string,
  emphasis = false,
  iconKind?: AssistantExecutionIconKind
): AssistantExecutionTextSegment => ({
  text: value,
  emphasis,
  iconKind
})

const param = (value: string): AssistantExecutionTextSegment => ({
  text: value,
  param: true
})

const sentence = (...segments: AssistantExecutionTextSegment[]): AssistantExecutionTextSegment[] =>
  segments

const readStringValue = (value: IpcJsonObject, key: string): string | undefined => {
  const candidate = value[key]
  return typeof candidate === 'string' && candidate.trim() ? candidate.trim() : undefined
}

const readFirstStringValue = (value: IpcJsonObject, keys: string[]): string | undefined => {
  for (const key of keys) {
    const candidate = readStringValue(value, key)
    if (candidate) return candidate
  }
  return undefined
}

const truncateMiddle = (value: string, maxLength: number): string => {
  if (value.length <= maxLength) return value
  const keep = Math.max(8, Math.floor((maxLength - 1) / 2))
  return `${value.slice(0, keep)}…${value.slice(-keep)}`
}

const fileLabelKeys = [
  'fileName',
  'file_name',
  'sourceName',
  'source_name',
  'sourcePath',
  'source_path',
  'outputPath',
  'path',
  'filePath',
  'file_path'
]
const queryLabelKeys = ['queryText', 'query', 'keyword', 'sourceNameQuery']

// Keep the fields used to render a tool next to the copy definitions. Persist neither
// the full edit payload nor the tool result in background task history.
const displayKeys = new Set([
  ...fileLabelKeys,
  ...queryLabelKeys,
  'paths',
  'terminalId',
  'hasInput',
  'command',
  'mode',
  'action',
  'url',
  'instruction',
  'range',
  'skillNames',
  'toolsetNames',
  'loadingFailures',
  'loadingSuccessfulNames'
])

export const pickToolDisplayInput = (input: IpcJsonObject): IpcJsonObject => ({
  ...Object.fromEntries(Object.entries(input).filter(([key]) => displayKeys.has(key))),
  ...(input['chars'] ? { hasInput: true } : {})
})

export const readToolFileLabel = (input?: IpcJsonObject): string =>
  (input && readFirstStringValue(input, fileLabelKeys)) || '目标文件'

const readToolQueryLabel = (input?: IpcJsonObject): string =>
  (input && readFirstStringValue(input, queryLabelKeys)) || '相关内容'

const readCommandLabel = (input?: IpcJsonObject): string => {
  if (!input) return '一条本地命令'
  const command = readStringValue(input, 'command')
  return command ? command.replace(/\s+/gu, ' ') : '一条本地命令'
}

const readWebUrlLabel = (input?: IpcJsonObject): string => {
  if (!input) return '网页'
  const url = readStringValue(input, 'url')
  return url ? truncateMiddle(url, 96) : '网页'
}

const readLoadToolsetNames = (input?: IpcJsonObject): string => {
  if (!input) return '新能力'
  const raw = (input as Record<string, IpcJsonValue>).toolsetNames
  if (!Array.isArray(raw)) return '新能力'
  const names = raw
    .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
    .map((toolsetId) => getRuntimeToolsetDisplayName(toolsetId as RuntimeToolsetId) || toolsetId)
  return names.length > 0 ? names.join('、') : '新能力'
}

type ToolItemCopy = {
  headerShort: string
  detail: AssistantExecutionTextSegment[]
}

type ToolItemRenderer = (
  input: IpcJsonObject | undefined,
  status: AssistantExecutionStatus
) => ToolItemCopy

const toolCopy = (headerShort: string, detail: AssistantExecutionTextSegment[]): ToolItemCopy => ({
  headerShort,
  detail
})

/** UI-only projection input; never changes model arguments or includes document bodies. */
export const getToolDisplayInput = (
  toolName: string,
  args: IpcJsonObject,
  data?: JsonValue
): JsonObject | undefined => {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return undefined
  if (toolName === 'browser_act' && data.action === 'act') {
    const action = data.executed
    if (
      action &&
      typeof action === 'object' &&
      !Array.isArray(action) &&
      typeof action.description === 'string' &&
      action.description.trim()
    )
      return {
        action: 'act',
        ...(typeof action.method === 'string' ? { method: action.method } : {}),
        instruction: action.description
      }
  }
  if (toolName === 'load_skill' && Array.isArray(data.requestedSkillNames))
    return {
      ...args,
      skillNames: data.requestedSkillNames,
      loadingFailures: data.unavailableSkills || [],
      loadingSuccessfulNames: [
        ...(Array.isArray(data.loadedSkillNames) ? data.loadedSkillNames : []),
        ...(Array.isArray(data.skippedDuplicateSkillNames) ? data.skippedDuplicateSkillNames : [])
      ]
    }
  if (toolName === 'load_toolset' && Array.isArray(data.toolsetNames))
    return {
      ...args,
      toolsetNames: data.toolsetNames,
      loadingFailures: data.loadingFailures || [],
      loadingSuccessfulNames: data.loadingSuccessfulNames || []
    }
  return undefined
}

export const getToolDisplayStatus = (
  input: IpcJsonObject | undefined,
  fallback: AssistantExecutionStatus
): AssistantExecutionStatus => {
  const failures = input && 'loadingFailures' in input ? input.loadingFailures : undefined
  const success =
    input && 'loadingSuccessfulNames' in input ? input.loadingSuccessfulNames : undefined
  return fallback !== 'running' && Array.isArray(failures) && failures.length
    ? Array.isArray(success) && success.length
      ? 'partial_failed'
      : 'failed'
    : fallback
}

const loadingCopy = (name: string, input?: IpcJsonObject): ToolItemCopy => {
  const failures = input && 'loadingFailures' in input ? input.loadingFailures : undefined
  const detail = sentence(text(`加载 ${name}`))
  if (Array.isArray(failures))
    for (const failure of failures) {
      if (failure && typeof failure === 'object' && !Array.isArray(failure))
        detail.push(text(`\n${String(failure.name || '')}：${String(failure.error || '加载失败')}`))
    }
  return toolCopy(`加载 ${name}`, detail)
}

const browserCopy = (input: IpcJsonObject | undefined, label: string) => {
  const instruction = input && readStringValue(input, 'instruction')
  return toolCopy(label, sentence(instruction ? param(instruction) : text(label)))
}

const TOOL_ITEM_RENDERERS: Record<RuntimeToolName, ToolItemRenderer> = {
  terminal_run: (input) =>
    toolCopy('执行命令', sentence(text('执行命令 '), param(readCommandLabel(input)))),
  terminal_write_stdin: (input) => {
    const label =
      input?.['action'] === 'close'
        ? '关闭终端'
        : input?.['action'] === 'interrupt'
          ? '中断程序'
          : input?.['chars'] || input?.['hasInput']
            ? '发送终端输入'
            : '读取终端输出'
    return toolCopy(label, sentence(text(label)))
  },
  file_read: (input) =>
    toolCopy('读取文件', sentence(text('读取文件 '), param(readToolFileLabel(input)))),
  file_write: (input) =>
    toolCopy('编辑文件', sentence(text('编辑文件 '), param(readToolFileLabel(input)))),
  file_edit: (input) =>
    toolCopy('编辑文件', sentence(text('编辑文件 '), param(readToolFileLabel(input)))),
  kb_search: (input) =>
    toolCopy('在知识库中搜索', sentence(text('在知识库中搜索 '), param(readToolQueryLabel(input)))),
  kb_list_documents: () => toolCopy('查看工作空间文档列表', sentence(text('查看工作空间文档列表'))),
  web_search: (input) =>
    toolCopy('搜索网页', sentence(text('搜索网页 '), param(readToolQueryLabel(input)))),
  web_fetch: (input) =>
    toolCopy('抓取网页', sentence(text('抓取网页 '), param(readWebUrlLabel(input)))),
  cua_get_api_reference: () => toolCopy('电脑操作', sentence(text('查看电脑操作说明'))),
  cua_run_code: (input) => {
    const description = input && readStringValue(input, 'description')
    return toolCopy('电脑操作', sentence(description ? param(description) : text('操作电脑')))
  },
  browser_open: (input) =>
    toolCopy('打开网页', sentence(text('打开网页 '), param(readWebUrlLabel(input)))),
  browser_list_tabs: () => toolCopy('列出标签', sentence(text('列出浏览器标签'))),
  browser_scroll: () => toolCopy('滚动页面', sentence(text('滚动页面'))),
  browser_screenshot: () => toolCopy('截取页面', sentence(text('截取页面'))),
  browser_inspect: (input) =>
    browserCopy(
      input,
      readStringValue(input || {}, 'mode') === 'observe' ? '查看页面' : '提取内容'
    ),
  browser_act: (input) => browserCopy(input, '操作页面'),
  browser_act_instruction: (input) => browserCopy(input, '操作页面'),
  read_image: () => toolCopy('读取图片', sentence(text('读取图片'))),
  ask_user_question: () => toolCopy('询问用户', sentence(text('等待用户确认关键信息'))),
  generate_image: (input) =>
    toolCopy('生成图片', sentence(text('生成图片 '), param(readToolFileLabel(input)))),
  load_skill: (input) => {
    const names = input && 'skillNames' in input ? input.skillNames : undefined
    const label = Array.isArray(names)
      ? names.filter((name): name is string => typeof name === 'string').join('、')
      : ''
    return loadingCopy(label || 'skill', input)
  },
  load_toolset: (input) => loadingCopy(readLoadToolsetNames(input), input),
  memory: () => toolCopy('更新长期记忆', sentence(text('更新长期记忆'))),
  read_chat_history: () => toolCopy('查看会话历史', sentence(text('查看会话历史'))),
  skill_list: () => toolCopy('查看 skill 配置', sentence(text('查看 skill 配置'))),
  skill_update: () => toolCopy('更新 skill 配置', sentence(text('更新 skill 配置'))),
  list_agent: () => toolCopy('查看子任务', sentence(text('查看子任务'))),
  delegate_to_subagent: () => toolCopy('分头处理', sentence(text('分头处理'))),
  update_plan: () => toolCopy('更新任务计划', sentence(text('更新任务计划'))),
  scheduled_task_list: () => toolCopy('查看定时任务', sentence(text('查看当前伙伴的定时任务'))),
  scheduled_task_create: () => toolCopy('创建定时任务', sentence(text('创建定时任务'))),
  scheduled_task_update: () => toolCopy('修改定时任务', sentence(text('修改定时任务'))),
  scheduled_task_delete: () => toolCopy('删除定时任务', sentence(text('删除定时任务')))
}

export const getAssistantToolItemCopy = (
  toolName: RuntimeToolName | 'unnamed',
  status: AssistantExecutionStatus,
  input?: IpcJsonObject
): ToolItemCopy =>
  toolName === 'unnamed'
    ? toolCopy('处理任务中的一步', sentence(text('处理任务中的一步')))
    : TOOL_ITEM_RENDERERS[toolName](input, status)
