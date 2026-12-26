import type { IpcJsonObject } from './types'
import type { RuntimeToolName } from './runtimeCapabilities'

export type AssistantExecutionStatus = 'running' | 'completed' | 'failed' | 'partial_failed'

export type AssistantExecutionIconKind =
  | 'search'
  | 'browser'
  | 'web'
  | 'image'
  | 'knowledge'
  | 'terminal'
  | 'document'
  | 'edit'
  | 'retry'
  | 'toolset_loading'
  | 'skill_loading'
  | 'compaction'
  | 'eye'
  | 'camera'
  | 'scroll'
  | 'extract'
  | 'window'
  | 'fetch'
  | 'question'
  | 'computer'
  | 'generate'
  | 'plan'
  | 'agent'
  | 'memory'
  | 'schedule'
  | 'config'
  | 'waiting'
  | 'default'

export type AssistantExecutionToolsetKey =
  | 'file-read'
  | 'file-edit'
  | 'kb'
  | 'terminal'
  | 'web-search'
  | 'browser'
  | 'image-read'
  | 'toolset_loading'
  | 'skill_loading'
  | 'generic'

export type AssistantExecutionTextSegment = {
  text: string
  emphasis?: boolean
  iconKind?: AssistantExecutionIconKind
  /** Preserve dynamic arguments verbatim during localization. */
  param?: boolean
}

const text = (value: string): AssistantExecutionTextSegment => ({ text: value })
const sentence = (...segments: AssistantExecutionTextSegment[]): AssistantExecutionTextSegment[] =>
  segments

const TOOL_UI_KINDS = {
  terminal_run: 'terminal',
  terminal_write_stdin: 'terminal',
  file_read: 'file-read',
  file_edit: 'file-edit',
  file_write: 'file-edit',
  kb_search: 'kb',
  kb_list_documents: 'kb',
  web_search: 'web-search',
  web_fetch: 'web-search',
  cua_get_api_reference: 'generic',
  cua_run_code: 'generic',
  browser_open: 'browser',
  browser_list_tabs: 'browser',
  browser_inspect: 'browser',
  browser_act: 'browser',
  browser_act_instruction: 'browser',
  browser_scroll: 'browser',
  browser_screenshot: 'browser',
  generate_image: 'generic',

  load_toolset: 'toolset_loading',
  load_skill: 'skill_loading',
  memory: 'generic',
  read_chat_history: 'generic',
  skill_list: 'generic',
  skill_update: 'generic',
  update_plan: 'generic',
  read_image: 'image-read',
  list_agent: 'generic',
  delegate_to_subagent: 'generic',
  ask_user_question: 'generic',
  scheduled_task_list: 'generic',
  scheduled_task_create: 'generic',
  scheduled_task_update: 'generic',
  scheduled_task_delete: 'generic'
} as const satisfies Record<RuntimeToolName, AssistantExecutionToolsetKey>

export const getAssistantToolUiKind = (
  toolName?: RuntimeToolName | 'unnamed'
): AssistantExecutionToolsetKey =>
  toolName && toolName !== 'unnamed' ? TOOL_UI_KINDS[toolName] : 'generic'

export const getAssistantToolIconKind = (
  toolsetKey: AssistantExecutionToolsetKey
): AssistantExecutionIconKind => {
  if (toolsetKey === 'file-edit') return 'edit'
  if (toolsetKey === 'file-read') return 'document'
  if (toolsetKey === 'web-search') return 'search'
  if (toolsetKey === 'kb') return 'knowledge'
  if (toolsetKey === 'browser') return 'browser'
  if (toolsetKey === 'image-read') return 'image'
  if (toolsetKey === 'toolset_loading') return 'toolset_loading'
  if (toolsetKey === 'skill_loading') return 'skill_loading'
  if (toolsetKey === 'terminal') return 'terminal'
  return 'default'
}

export const getAssistantMixedStatus = (
  statuses: readonly AssistantExecutionStatus[],
  fallback: AssistantExecutionStatus = 'completed'
): AssistantExecutionStatus => {
  if (statuses.length === 0) return fallback
  if (statuses.some((status) => status === 'running')) return 'running'
  const hasCompleted = statuses.some((status) => status === 'completed')
  const hasFailed = statuses.some((status) => status === 'failed')
  const hasPartialFailed = statuses.some((status) => status === 'partial_failed')
  if (hasPartialFailed || (hasCompleted && hasFailed)) return 'partial_failed'
  if (hasFailed) return 'failed'
  return 'completed'
}

type StatusText = Record<AssistantExecutionStatus, string>

const statusText = (
  status: AssistantExecutionStatus,
  values: StatusText
): AssistantExecutionTextSegment[] => sentence(text(values[status]))

/** Fallback summaries for non-tool process groups (e.g. search mode kb placeholder). */
export const getAssistantToolSummaryText = (
  toolsetKey: AssistantExecutionToolsetKey,
  status: AssistantExecutionStatus,
  count = 1
): AssistantExecutionTextSegment[] => {
  const normalizedCount = String(Math.max(1, count))
  if (toolsetKey === 'file-read') {
    return statusText(status, {
      running: `正在读取 ${normalizedCount} 个文件`,
      completed: `已读取 ${normalizedCount} 个文件`,
      partial_failed: `部分读取 ${normalizedCount} 个文件失败`,
      failed: `读取 ${normalizedCount} 个文件失败`
    })
  }
  if (toolsetKey === 'file-edit') {
    return statusText(status, {
      running: `正在编辑 ${normalizedCount} 个文件`,
      completed: `已编辑 ${normalizedCount} 个文件`,
      partial_failed: `部分编辑 ${normalizedCount} 个文件失败`,
      failed: `编辑 ${normalizedCount} 个文件失败`
    })
  }
  if (toolsetKey === 'kb') {
    return statusText(status, {
      running: '正在检索知识库',
      completed: '已检索知识库',
      partial_failed: '部分知识库检索失败',
      failed: '检索知识库失败'
    })
  }
  if (toolsetKey === 'terminal') {
    return statusText(status, {
      running: '正在执行终端指令',
      completed: '已执行终端指令',
      partial_failed: '部分终端指令执行失败',
      failed: '执行终端指令失败'
    })
  }
  if (toolsetKey === 'web-search') {
    return statusText(status, {
      running: '正在搜索网页',
      completed: '已搜索网页',
      partial_failed: '部分网页搜索失败',
      failed: '搜索网页失败'
    })
  }
  if (toolsetKey === 'browser') {
    return statusText(status, {
      running: '正在操作浏览器',
      completed: `已操作浏览器 ${normalizedCount} 次`,
      partial_failed: '部分浏览器操作失败',
      failed: '浏览器操作失败'
    })
  }
  if (toolsetKey === 'toolset_loading') {
    return statusText(status, {
      running: '加载工具包',
      completed: '加载工具包',
      partial_failed: '部分工具包加载失败',
      failed: '工具包加载失败'
    })
  }
  if (toolsetKey === 'skill_loading') {
    return statusText(status, {
      running: '加载 skill',
      completed: '加载 skill',
      partial_failed: '部分 skill 加载失败',
      failed: 'skill 加载失败'
    })
  }
  return statusText(status, {
    running: '正在处理任务',
    completed: '已处理任务',
    partial_failed: '部分任务处理失败',
    failed: '处理任务失败'
  })
}

const toolIcons: Partial<Record<RuntimeToolName, AssistantExecutionIconKind>> = {
  web_fetch: 'fetch',
  browser_open: 'web',
  browser_list_tabs: 'window',
  browser_screenshot: 'camera',
  browser_scroll: 'scroll',
  ask_user_question: 'question',
  cua_run_code: 'computer',
  cua_get_api_reference: 'computer',
  generate_image: 'generate',
  update_plan: 'plan',
  list_agent: 'agent',
  delegate_to_subagent: 'agent',
  memory: 'memory',
  scheduled_task_list: 'schedule',
  scheduled_task_create: 'schedule',
  scheduled_task_update: 'schedule',
  scheduled_task_delete: 'schedule',
  read_chat_history: 'config',
  skill_list: 'config',
  skill_update: 'config'
}

export const resolveItemIconKind = (
  item: {
    toolName?: RuntimeToolName | 'unnamed'
    input?: IpcJsonObject
    headerShortText?: string
  },
  fallbackToolsetKey?: AssistantExecutionToolsetKey
): AssistantExecutionIconKind => {
  if (item.toolName === 'browser_inspect')
    return item.input && 'mode' in item.input && item.input.mode === 'observe' ? 'eye' : 'extract'
  if (item.toolName && item.toolName !== 'unnamed') {
    return (
      toolIcons[item.toolName] ?? getAssistantToolIconKind(getAssistantToolUiKind(item.toolName))
    )
  }
  return getAssistantToolIconKind(fallbackToolsetKey || 'generic')
}
