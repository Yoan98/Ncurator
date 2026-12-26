export const AI_TOOL_FAMILY_IDS = [
  'terminal',
  'text-file',
  'kb',
  'web',
  'browser',
  'computer-use',
  'image-generation',
  'subagent',
  'agent-control',
  'scheduled-tasks',
  'skill-management',
  'chat-history'
] as const

export type RuntimeToolFamilyId = (typeof AI_TOOL_FAMILY_IDS)[number]

type RuntimeToolCatalogEntry = {
  familyId: RuntimeToolFamilyId
  toolsetId: string
  subagent: boolean
}

export const RUNTIME_TOOL_CATALOG = {
  terminal_run: { familyId: 'terminal', toolsetId: 'terminal', subagent: true },
  terminal_write_stdin: { familyId: 'terminal', toolsetId: 'terminal', subagent: true },
  file_read: { familyId: 'text-file', toolsetId: 'text-file', subagent: true },
  file_write: { familyId: 'text-file', toolsetId: 'text-file', subagent: true },
  file_edit: { familyId: 'text-file', toolsetId: 'text-file', subagent: true },
  kb_search: { familyId: 'kb', toolsetId: 'kb-retrieval', subagent: true },
  kb_list_documents: { familyId: 'kb', toolsetId: 'kb-retrieval', subagent: true },
  web_search: { familyId: 'web', toolsetId: 'web', subagent: true },
  web_fetch: { familyId: 'web', toolsetId: 'web', subagent: true },
  cua_get_api_reference: { familyId: 'computer-use', toolsetId: 'computer-use', subagent: true },
  cua_run_code: { familyId: 'computer-use', toolsetId: 'computer-use', subagent: true },
  browser_open: { familyId: 'browser', toolsetId: 'browser', subagent: true },
  browser_list_tabs: { familyId: 'browser', toolsetId: 'browser', subagent: true },
  browser_inspect: { familyId: 'browser', toolsetId: 'browser', subagent: true },
  browser_act: { familyId: 'browser', toolsetId: 'browser', subagent: true },
  browser_act_instruction: { familyId: 'browser', toolsetId: 'browser', subagent: true },
  browser_scroll: { familyId: 'browser', toolsetId: 'browser', subagent: true },
  browser_screenshot: { familyId: 'browser', toolsetId: 'browser', subagent: true },
  generate_image: { familyId: 'image-generation', toolsetId: 'image-generation', subagent: false },

  load_toolset: { familyId: 'agent-control', toolsetId: 'agent-control', subagent: true },
  load_skill: { familyId: 'agent-control', toolsetId: 'agent-control', subagent: true },
  update_plan: { familyId: 'agent-control', toolsetId: 'agent-control', subagent: true },
  read_image: { familyId: 'agent-control', toolsetId: 'agent-control', subagent: true },
  list_agent: { familyId: 'subagent', toolsetId: 'subagent', subagent: false },
  delegate_to_subagent: { familyId: 'subagent', toolsetId: 'subagent', subagent: false },
  ask_user_question: { familyId: 'agent-control', toolsetId: 'agent-control', subagent: false },
  scheduled_task_list: {
    familyId: 'scheduled-tasks',
    toolsetId: 'scheduled-tasks',
    subagent: false
  },
  scheduled_task_create: {
    familyId: 'scheduled-tasks',
    toolsetId: 'scheduled-tasks',
    subagent: false
  },
  scheduled_task_update: {
    familyId: 'scheduled-tasks',
    toolsetId: 'scheduled-tasks',
    subagent: false
  },
  scheduled_task_delete: {
    familyId: 'scheduled-tasks',
    toolsetId: 'scheduled-tasks',
    subagent: false
  },
  memory: { familyId: 'agent-control', toolsetId: 'agent-control', subagent: false },
  read_chat_history: { familyId: 'chat-history', toolsetId: 'chat-history', subagent: false },
  skill_list: { familyId: 'skill-management', toolsetId: 'skill-management', subagent: false },
  skill_update: { familyId: 'skill-management', toolsetId: 'skill-management', subagent: false }
} as const satisfies Record<string, RuntimeToolCatalogEntry>

export type RuntimeToolName = keyof typeof RUNTIME_TOOL_CATALOG

export type RuntimeToolsetId = (typeof RUNTIME_TOOL_CATALOG)[RuntimeToolName]['toolsetId']

export const RUNTIME_TOOL_NAMES = Object.keys(RUNTIME_TOOL_CATALOG) as RuntimeToolName[]

export const RUNTIME_TOOLSET_IDS = [
  ...new Set(RUNTIME_TOOL_NAMES.map((toolName) => RUNTIME_TOOL_CATALOG[toolName].toolsetId))
] as RuntimeToolsetId[]

export const resolveRuntimeToolName = (name: string): RuntimeToolName | undefined =>
  Object.hasOwn(RUNTIME_TOOL_CATALOG, name) ? (name as RuntimeToolName) : undefined

const RUNTIME_TOOLSET_DISPLAY_NAMES = {
  terminal: '命令执行器',
  'text-file': '文件编辑器',
  'kb-retrieval': '资料查阅器',
  'computer-use': '电脑操作',
  subagent: '子 Agent',
  web: '网页检索',
  browser: '内置浏览器',
  'image-generation': '模型生图',
  'agent-control': '任务控制',
  'scheduled-tasks': '定时任务',
  'chat-history': '会话历史',
  'skill-management': 'skill 管理'
} as const satisfies Record<RuntimeToolsetId, string>

export const getRuntimeToolsetDisplayName = (toolsetId: string): string | undefined =>
  RUNTIME_TOOLSET_DISPLAY_NAMES[toolsetId as RuntimeToolsetId]
