export const AI_TOOL_FAMILY_IDS = [
  'terminal',
  'text-file',
  'kb',
  'docx',
  'pdf',
  'ppt',
  'excel',
  'web',
  'computer-use',
  'image-generation',
  'video-editing',
  'agent-control',
  'scheduled-tasks',
  'skill-management'
] as const

export type RuntimeToolFamilyId = (typeof AI_TOOL_FAMILY_IDS)[number]

type RuntimeToolCatalogEntry = {
  familyId: RuntimeToolFamilyId
  toolsetId: string
}

export const RUNTIME_TOOL_CATALOG = {
  terminal_run: { familyId: 'terminal', toolsetId: 'terminal' },
  terminal_read: { familyId: 'terminal', toolsetId: 'terminal' },
  terminal_stop: { familyId: 'terminal', toolsetId: 'terminal' },
  file_read: { familyId: 'text-file', toolsetId: 'text-file' },
  file_search: { familyId: 'text-file', toolsetId: 'text-file' },
  file_edit: { familyId: 'text-file', toolsetId: 'text-file' },
  kb_search: { familyId: 'kb', toolsetId: 'kb-retrieval' },
  kb_list_documents: { familyId: 'kb', toolsetId: 'kb-retrieval' },
  docx_read_annotations: { familyId: 'docx', toolsetId: 'docx-read' },
  docx_read_outline: { familyId: 'docx', toolsetId: 'docx-read' },
  docx_search: { familyId: 'docx', toolsetId: 'docx-read' },
  docx_read_nodes: { familyId: 'docx', toolsetId: 'docx-read' },
  docx_content_edit: { familyId: 'docx', toolsetId: 'docx-write' },
  docx_format: { familyId: 'docx', toolsetId: 'docx-write' },
  docx_table_edit: { familyId: 'docx', toolsetId: 'docx-write' },
  docx_comments_revisions: { familyId: 'docx', toolsetId: 'docx-write' },
  pdf_outline: { familyId: 'pdf', toolsetId: 'pdf-read' },
  pdf_search: { familyId: 'pdf', toolsetId: 'pdf-read' },
  pdf_read_pages: { familyId: 'pdf', toolsetId: 'pdf-read' },
  ppt_read_outline: { familyId: 'ppt', toolsetId: 'ppt-read' },
  ppt_read_slides: { familyId: 'ppt', toolsetId: 'ppt-read' },
  ppt_search: { familyId: 'ppt', toolsetId: 'ppt-read' },
  ppt_edit: { familyId: 'ppt', toolsetId: 'ppt-write' },
  excel_read: { familyId: 'excel', toolsetId: 'excel-read' },
  excel_edit: { familyId: 'excel', toolsetId: 'excel-write' },
  web_search: { familyId: 'web', toolsetId: 'web-browsing' },
  cua_get_api_reference: { familyId: 'computer-use', toolsetId: 'computer-use' },
  cua_run_code: { familyId: 'computer-use', toolsetId: 'computer-use' },
  browser_use: { familyId: 'web', toolsetId: 'web-browsing' },
  generate_image: { familyId: 'image-generation', toolsetId: 'image-generation' },
  video_clip_edit: { familyId: 'video-editing', toolsetId: 'video-editing' },
  video_visual_edit: { familyId: 'video-editing', toolsetId: 'video-editing' },
  video_audio_edit: { familyId: 'video-editing', toolsetId: 'video-editing' },
  video_export: { familyId: 'video-editing', toolsetId: 'video-editing' },

  load_toolset: { familyId: 'agent-control', toolsetId: 'agent-control' },
  load_skill: { familyId: 'agent-control', toolsetId: 'agent-control' },
  update_plan: { familyId: 'agent-control', toolsetId: 'agent-control' },
  read_image: { familyId: 'agent-control', toolsetId: 'agent-control' },
  list_agent: { familyId: 'agent-control', toolsetId: 'agent-control' },
  delegate_to_subagent: { familyId: 'agent-control', toolsetId: 'agent-control' },
  ask_user_question: { familyId: 'agent-control', toolsetId: 'agent-control' },
  scheduled_task_list: { familyId: 'scheduled-tasks', toolsetId: 'scheduled-tasks' },
  scheduled_task_action: { familyId: 'scheduled-tasks', toolsetId: 'scheduled-tasks' },
  memory: { familyId: 'agent-control', toolsetId: 'agent-control' },
  skill_config: { familyId: 'skill-management', toolsetId: 'skill-management' }
} as const satisfies Record<string, RuntimeToolCatalogEntry>

export type RuntimeToolName = keyof typeof RUNTIME_TOOL_CATALOG

export type RuntimeToolsetId = (typeof RUNTIME_TOOL_CATALOG)[RuntimeToolName]['toolsetId']

export const RUNTIME_TOOL_NAMES = Object.keys(RUNTIME_TOOL_CATALOG) as RuntimeToolName[]

export const RUNTIME_TOOLSET_IDS = [
  ...new Set(RUNTIME_TOOL_NAMES.map((toolName) => RUNTIME_TOOL_CATALOG[toolName].toolsetId))
] as RuntimeToolsetId[]

/**
 * 历史记录里仍可能保存旧工具名；展示层通过该别名表还原到当前工具，
 * 避免旧会话的步骤因为目录里找不到名字而退化成 generic。
 */
const LEGACY_RUNTIME_TOOL_NAME_ALIASES = {
  text_file_read: 'file_read',
  text_file_search: 'file_search',
  text_file_edit: 'file_edit'
} as const satisfies Record<string, RuntimeToolName>

export const resolveRuntimeToolName = (toolName: string): RuntimeToolName | undefined => {
  const normalized =
    LEGACY_RUNTIME_TOOL_NAME_ALIASES[toolName as keyof typeof LEGACY_RUNTIME_TOOL_NAME_ALIASES] ??
    toolName
  return Object.prototype.hasOwnProperty.call(RUNTIME_TOOL_CATALOG, normalized)
    ? (normalized as RuntimeToolName)
    : undefined
}

const RUNTIME_TOOLSET_DISPLAY_NAMES = {
  terminal: '命令执行器',
  'text-file': '文件编辑器',
  'kb-retrieval': '资料查阅器',
  'computer-use': '电脑操作',
  'web-browsing': '网页浏览器',
  'docx-read': 'docx 阅读器',
  'docx-write': 'docx 编辑器',
  'pdf-read': 'PDF 阅读器',
  'ppt-read': 'PPT 阅读器',
  'ppt-write': 'PPT 编辑器',
  'excel-read': 'Excel 阅读器',
  'excel-write': 'Excel 编辑器',
  'image-generation': '模型生图',
  'video-editing': '视频剪辑',
  'agent-control': '任务控制',
  'scheduled-tasks': '定时任务',
  'skill-management': 'skill 管理'
} as const satisfies Record<RuntimeToolsetId, string>

export const getRuntimeToolsetDisplayName = (toolsetId: string): string | undefined =>
  RUNTIME_TOOLSET_DISPLAY_NAMES[toolsetId as RuntimeToolsetId]
