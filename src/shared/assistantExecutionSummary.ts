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
  | 'docx-read'
  | 'docx-edit'
  | 'file-read'
  | 'file-edit'
  | 'pdf-read'
  | 'ppt-read'
  | 'ppt-search'
  | 'ppt-edit'
  | 'excel-read'
  | 'excel-edit'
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
  terminal_read: 'terminal',
  terminal_stop: 'terminal',
  file_read: 'file-read',
  file_search: 'file-read',
  file_edit: 'file-edit',
  kb_search: 'kb',
  kb_list_documents: 'kb',
  docx_read_outline: 'docx-read',
  docx_search: 'docx-read',
  docx_read_annotations: 'docx-read',
  docx_read_nodes: 'docx-read',
  docx_content_edit: 'docx-edit',
  docx_format: 'docx-edit',
  docx_table_edit: 'docx-edit',
  docx_comments_revisions: 'docx-edit',
  pdf_outline: 'pdf-read',
  pdf_search: 'pdf-read',
  pdf_read_pages: 'pdf-read',
  ppt_read_outline: 'ppt-read',
  ppt_read_slides: 'ppt-read',
  ppt_search: 'ppt-search',
  ppt_edit: 'ppt-edit',
  excel_read: 'excel-read',
  excel_edit: 'excel-edit',
  web_search: 'web-search',
  cua_get_api_reference: 'generic',
  cua_run_code: 'generic',
  browser_use: 'browser',
  generate_image: 'generic',

  load_toolset: 'toolset_loading',
  load_skill: 'skill_loading',
  memory: 'generic',
  skill_config: 'generic',
  update_plan: 'generic',
  read_image: 'image-read',
  list_agent: 'generic',
  delegate_to_subagent: 'generic',
  ask_user_question: 'generic',
  scheduled_task_list: 'generic',
  scheduled_task_action: 'generic'
} as const satisfies Record<RuntimeToolName, AssistantExecutionToolsetKey>

export const getAssistantToolUiKind = (
  toolName?: RuntimeToolName | 'unnamed'
): AssistantExecutionToolsetKey =>
  toolName && toolName !== 'unnamed' ? TOOL_UI_KINDS[toolName] : 'generic'

export const getAssistantToolIconKind = (
  toolsetKey: AssistantExecutionToolsetKey
): AssistantExecutionIconKind => {
  if (toolsetKey === 'docx-edit' || toolsetKey === 'file-edit') return 'edit'
  if (
    toolsetKey === 'docx-read' ||
    toolsetKey === 'file-read' ||
    toolsetKey === 'pdf-read' ||
    toolsetKey === 'ppt-read' ||
    toolsetKey === 'excel-read'
  ) {
    return 'document'
  }
  if (toolsetKey === 'ppt-search' || toolsetKey === 'web-search') return 'search'
  if (toolsetKey === 'ppt-edit' || toolsetKey === 'excel-edit') return 'edit'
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
  if (toolsetKey === 'docx-read') {
    return statusText(status, {
      running: `正在读取 ${normalizedCount} 个 Word 文档`,
      completed: `已读取 ${normalizedCount} 个 Word 文档`,
      partial_failed: `部分读取 ${normalizedCount} 个 Word 文档失败`,
      failed: `读取 ${normalizedCount} 个 Word 文档失败`
    })
  }
  if (toolsetKey === 'docx-edit') {
    return statusText(status, {
      running: `正在编辑 ${normalizedCount} 个 Word 文档`,
      completed: `已编辑 ${normalizedCount} 个 Word 文档`,
      partial_failed: `部分编辑 ${normalizedCount} 个 Word 文档失败`,
      failed: `编辑 ${normalizedCount} 个 Word 文档失败`
    })
  }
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
  if (toolsetKey === 'pdf-read') {
    return statusText(status, {
      running: `正在读取 ${normalizedCount} 个 PDF 文件`,
      completed: `已读取 ${normalizedCount} 个 PDF 文件`,
      partial_failed: `部分读取 ${normalizedCount} 个 PDF 文件失败`,
      failed: `读取 ${normalizedCount} 个 PDF 文件失败`
    })
  }
  if (toolsetKey === 'ppt-read') {
    return statusText(status, {
      running: `正在读取 ${normalizedCount} 个 PPT 文件`,
      completed: `已读取 ${normalizedCount} 个 PPT 文件`,
      partial_failed: `部分读取 ${normalizedCount} 个 PPT 文件失败`,
      failed: `读取 ${normalizedCount} 个 PPT 文件失败`
    })
  }
  if (toolsetKey === 'ppt-search') {
    return statusText(status, {
      running: '正在搜索 PPT',
      completed: '已搜索 PPT',
      partial_failed: '部分 PPT 搜索失败',
      failed: '搜索 PPT 失败'
    })
  }
  if (toolsetKey === 'ppt-edit') {
    return statusText(status, {
      running: `正在编辑 ${normalizedCount} 个 PPT 文件`,
      completed: `已编辑 ${normalizedCount} 个 PPT 文件`,
      partial_failed: `部分编辑 ${normalizedCount} 个 PPT 文件失败`,
      failed: `编辑 ${normalizedCount} 个 PPT 文件失败`
    })
  }
  if (toolsetKey === 'excel-read') {
    return statusText(status, {
      running: `正在读取 ${normalizedCount} 个 Excel 文件`,
      completed: `已读取 ${normalizedCount} 个 Excel 文件`,
      partial_failed: `部分读取 ${normalizedCount} 个 Excel 文件失败`,
      failed: `读取 ${normalizedCount} 个 Excel 文件失败`
    })
  }
  if (toolsetKey === 'excel-edit') {
    return statusText(status, {
      running: `正在编辑 ${normalizedCount} 个 Excel 文件`,
      completed: `已编辑 ${normalizedCount} 个 Excel 文件`,
      partial_failed: `部分编辑 ${normalizedCount} 个 Excel 文件失败`,
      failed: `编辑 ${normalizedCount} 个 Excel 文件失败`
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
  ask_user_question: 'question',
  cua_run_code: 'computer',
  cua_get_api_reference: 'computer',
  generate_image: 'generate',
  file_search: 'search',
  docx_search: 'search',
  pdf_search: 'search',
  update_plan: 'plan',
  list_agent: 'agent',
  delegate_to_subagent: 'agent',
  memory: 'memory',
  scheduled_task_list: 'schedule',
  scheduled_task_action: 'schedule',
  skill_config: 'config'
}

export const resolveItemIconKind = (
  item: {
    toolName?: RuntimeToolName | 'unnamed'
    input?: IpcJsonObject
    headerShortText?: string
  },
  fallbackToolsetKey?: AssistantExecutionToolsetKey
): AssistantExecutionIconKind => {
  if (item.toolName === 'browser_use') {
    const action = item.input && 'action' in item.input ? item.input.action : undefined
    const headerShort = item.headerShortText || ''
    if (action === 'navigate' || headerShort === '打开网页') return 'web'
    if (action === 'observe' || headerShort === '查看页面') return 'eye'
    if (action === 'extract' || headerShort === '提取内容') return 'extract'
    if (action === 'act' || action === 'act_instruction' || headerShort === '操作页面')
      return 'browser'
    if (action === 'screenshot' || headerShort === '截取页面') return 'camera'
    if (action === 'scroll' || headerShort === '滚动页面') return 'scroll'
    if (action === 'list_tabs' || headerShort === '列出标签') return 'window'
    return 'browser'
  }
  if (item.toolName === 'web_search') {
    const type = item.input && 'type' in item.input ? item.input.type : undefined
    const headerShort = item.headerShortText || ''
    if (type === 'fetch' || headerShort === '抓取网页') return 'fetch'
    return 'search'
  }
  if (item.toolName && item.toolName !== 'unnamed') {
    return (
      toolIcons[item.toolName] ?? getAssistantToolIconKind(getAssistantToolUiKind(item.toolName))
    )
  }
  return getAssistantToolIconKind(fallbackToolsetKey || 'generic')
}

/** Display the newest action once, followed by previous calls in reverse chronological order. */
export function activityRows<
  T extends Parameters<typeof resolveItemIconKind>[0] & { createdAt: number }
>(groups: readonly { items: readonly T[] }[]) {
  return groups
    .flatMap((group) => group.items)
    .sort((a, b) => a.createdAt - b.createdAt)
    .reverse()
    .map((item) => ({ item, icon: resolveItemIconKind(item) }))
}
