import { RUNTIME_TOOL_CATALOG } from '../../../../shared/runtimeCapabilities'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import type { ActivityGlyph } from './ActivityIcon'
import type { ActivityRow } from './assistantTimeline'
import type { AssistantProcessGroupItem } from './types'

// The timeline follows toolsets except for web browsing and agent controls.
const groupIcons = {
  terminal: 'terminal',
  'text-file': 'file',
  'kb-retrieval': 'books',
  'docx-read': 'word',
  'docx-write': 'wordEdit',
  'pdf-read': 'pdf',
  'ppt-read': 'slides',
  'ppt-write': 'slidesEdit',
  'excel-read': 'sheet',
  'excel-write': 'sheetEdit',
  'computer-use': 'monitor',
  'image-generation': 'generate',
  'skill-management': 'sliders',
  'scheduled-tasks': 'clock',
  web_search: 'web',
  browser_use: 'browser',
  read_image: 'photo',
  delegate_to_subagent: 'people',
  list_agent: 'progress',
  load_toolset: 'box',
  load_skill: 'puzzle',
  update_plan: 'list',
  memory: 'brain',
  ask_user_question: 'question',
  unnamed: 'default',
  finished: 'people',
  stopped: 'people',
  failed: 'people',
  terminalStopped: 'terminal'
} as const satisfies Record<string, ActivityGlyph>
export type ActivityGroup = keyof typeof groupIcons
export function groupIcon(group: ActivityGroup) {
  return groupIcons[group]
}
export function activityGroup(
  row: ActivityRow,
  tasks?: ReadonlyMap<string, BackgroundTask>
): ActivityGroup {
  if (row.kind === 'child') return 'delegate_to_subagent'
  if (row.kind === 'receipt') {
    const task = tasks?.get(row.message.inputTaskId || '')
    if (task?.kind === 'terminal') return 'terminalStopped'
    if (row.message.inputSource === 'termination' || task?.status === 'cancelled') return 'stopped'
    return task?.status === 'failed' || task?.status === 'interrupted' ? 'failed' : 'finished'
  }
  const name = row.item.toolName
  if (!name || name === 'unnamed') return 'unnamed'
  if (name in groupIcons) return name as ActivityGroup
  const key = RUNTIME_TOOL_CATALOG[name].toolsetId
  return key === 'web-browsing' || key === 'agent-control' ? 'unnamed' : key
}

export function toolAction(item: AssistantProcessGroupItem) {
  const name = item.toolName
  const input = item.input as Record<string, unknown> | undefined
  const action = input?.action
  const type = input?.type
  switch (name) {
    case 'terminal_write_stdin':
      if (action === 'close') return 'terminal_close'
      if (action === 'interrupt') return 'terminal_interrupt'
      return input?.hasInput || input?.chars ? 'terminal_input' : name
    case 'web_search':
      return type === 'fetch' ? 'fetch' : name
    case 'browser_use':
      switch (action) {
        case 'navigate':
        case 'list_tabs':
        case 'observe':
        case 'extract':
        case 'screenshot':
        case 'scroll':
          return action
        default:
          return 'act'
      }
    case 'excel_read':
      return type === 'search'
        ? 'excel_search'
        : type === 'range'
          ? 'excel_range'
          : type === 'style'
            ? 'excel_style'
            : name
    case 'memory':
      return action === 'edit' ? 'memory_edit' : name
    case 'skill_config':
      return action === 'update' ? 'configure' : name
    case 'scheduled_task_action':
      return action === 'update'
        ? 'update_schedule'
        : action === 'delete'
          ? 'delete_schedule'
          : name
    default:
      return name || 'unnamed'
  }
}
const detailIcons: Partial<Record<ReturnType<typeof toolAction>, ActivityGlyph>> = {
  terminal_write_stdin: 'readout',
  file_edit: 'pen',
  kb_search: 'lens',
  fetch: 'fetch',
  navigate: 'navigate',
  list_tabs: 'tabs',
  observe: 'look',
  extract: 'extract',
  act: 'click',
  screenshot: 'camera',
  scroll: 'scroll',
  cua_get_api_reference: 'file',
  docx_search: 'lens',
  ppt_search: 'lens',
  pdf_search: 'lens',
  excel_search: 'lens'
}
export function detailIcon(group: ActivityGroup, item: AssistantProcessGroupItem) {
  return detailIcons[toolAction(item)] ?? groupIcon(group)
}
