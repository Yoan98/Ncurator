import { RUNTIME_TOOL_CATALOG } from '../../../../shared/runtimeCapabilities'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import type { ActivityGlyph } from './ActivityIcon'
import type { ActivityRow } from './assistantTimeline'
import type { AssistantProcessGroupItem } from './types'

// The timeline follows toolsets except for agent controls.
const groupIcons = {
  terminal: 'terminal',
  'text-file': 'file',
  'kb-retrieval': 'books',
  'computer-use': 'monitor',
  subagent: 'people',
  'image-generation': 'generate',
  'chat-history': 'clock',
  'skill-management': 'sliders',
  'scheduled-tasks': 'clock',
  web: 'web',
  browser: 'browser',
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
    case 'browser_open':
      return 'navigate'
    case 'browser_list_tabs':
      return 'list_tabs'
    case 'browser_inspect':
      return input?.mode === 'observe' ? 'observe' : 'extract'
    case 'browser_act':
    case 'browser_act_instruction':
      return 'act'
    case 'browser_screenshot':
      return 'screenshot'
    case 'browser_scroll':
      return 'scroll'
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
  cua_get_api_reference: 'file'
}
export function detailIcon(group: ActivityGroup, item: AssistantProcessGroupItem) {
  return detailIcons[toolAction(item)] ?? groupIcon(group)
}
