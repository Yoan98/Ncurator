import { browserTerminalAction } from '../../../../shared/assistantExecutionSummary'
import { RUNTIME_TOOL_CATALOG } from '../../../../shared/runtimeCapabilities'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import type { ActivityGlyph } from './ActivityIcon'
import type { ActivityRow } from './assistantTimeline'
import type { AssistantProcessGroupItem } from './types'

// The timeline follows toolsets except for agent controls.
const groupIcons = {
  terminal: 'terminal',
  'text-file': 'files',
  'kb-retrieval': 'books',
  'computer-use': 'monitor',
  subagent: 'people',
  'image-generation': 'generate',
  'chat-history': 'chatHistory',
  'skill-management': 'puzzle',
  'scheduled-tasks': 'calendarClock',
  web: 'globe',
  browser: 'browser',
  read_image: 'photo',
  delegate_to_subagent: 'dispatch',
  list_agent: 'checkProgress',
  load_toolset: 'box',
  update_plan: 'list',
  memory: 'brain',
  ask_user_question: 'question',
  unnamed: 'default',
  finished: 'success',
  stopped: 'people',
  failed: 'failure',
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
  if (name === 'terminal_run' && browserTerminalAction(row.item.input)) return 'browser'
  if (name in groupIcons) return name as ActivityGroup
  const key = RUNTIME_TOOL_CATALOG[name].toolsetId
  return key === 'agent-control' ? 'unnamed' : key
}

export function toolAction(item: AssistantProcessGroupItem) {
  const name = item.toolName
  const input = item.input as Record<string, unknown> | undefined
  const action = input?.action

  switch (name) {
    case 'terminal_write_stdin':
      if (action === 'close') return 'terminal_close'
      if (action === 'interrupt') return 'terminal_interrupt'
      return input?.hasInput || input?.chars ? 'terminal_input' : name
    case 'file_write':
      return 'file_edit'
    case 'web_fetch':
      return 'fetch'
    case 'terminal_run':
      return browserTerminalAction(item.input) ?? name
    case 'memory':
      return action === 'edit' ? 'memory_edit' : name
    case 'skill_update':
      return 'configure'
    case 'scheduled_task_update':
      return 'update_schedule'
    case 'scheduled_task_delete':
      return 'delete_schedule'
    default:
      return name || 'unnamed'
  }
}
type IconAction = ReturnType<typeof toolAction> | 'file_write'
const detailIcons: Partial<Record<IconAction, ActivityGlyph>> = {
  terminal_write_stdin: 'readout',
  file_write: 'filePlus',
  file_edit: 'filePen',
  kb_search: 'lens',
  kb_list_documents: 'documents',
  web_search: 'web',
  fetch: 'fetch',
  navigate: 'navigate',
  list_tabs: 'tabs',
  observe: 'look',
  extract: 'extract',
  act: 'click',
  screenshot: 'camera',
  scroll: 'scroll',
  cua_run_code: 'operate',
  cua_get_api_reference: 'fileCode',
  scheduled_task_list: 'calendarDays',
  scheduled_task_create: 'calendarPlus',
  update_schedule: 'calendarPen',
  delete_schedule: 'calendarDelete',
  skill_list: 'skillList',
  configure: 'skillSettings'
}
export function detailIcon(group: ActivityGroup, item: AssistantProcessGroupItem) {
  // Write and edit share the file summary wording but have distinct action icons.
  const action = item.toolName === 'file_write' ? item.toolName : toolAction(item)
  return detailIcons[action] ?? groupIcon(group)
}
