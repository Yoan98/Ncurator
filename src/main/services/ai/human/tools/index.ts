import type { AiToolFamilyId, ToolFamilyDefinition } from './types'
import { imageGenerationToolFamily } from './imageGeneration'
import { buildKbCapabilityTools } from './kb/retrievalTools'
import { terminalToolFamily } from './terminal'
import { textFileToolFamily } from './textFile'
import { computerUseToolFamily } from './computerUse'
import { browserToolFamily } from './browser'
import { webToolFamily } from './web'
import { agentControlToolFamily } from './agentControl'
import { subagentToolFamily } from './subagent'
import { scheduledTasksToolFamily } from './scheduledTasks'
import { chatHistoryToolFamily } from './chatHistory'
import { skillManagementToolFamily } from './skillManagement'

const kbToolFamily: ToolFamilyDefinition = {
  familyId: 'kb',
  buildTools: ({ ctx, runId, taskId }) => buildKbCapabilityTools({ ctx, runId, taskId })
}

export const TOOL_FAMILY_DEFINITIONS: Record<AiToolFamilyId, ToolFamilyDefinition> = {
  terminal: terminalToolFamily,
  'text-file': textFileToolFamily,
  kb: kbToolFamily,
  web: webToolFamily,
  browser: browserToolFamily,
  'computer-use': computerUseToolFamily,
  'image-generation': imageGenerationToolFamily,
  subagent: subagentToolFamily,
  'agent-control': agentControlToolFamily,
  'scheduled-tasks': scheduledTasksToolFamily,
  'chat-history': chatHistoryToolFamily,
  'skill-management': skillManagementToolFamily
}

export const getToolFamilyDefinition = (familyId: AiToolFamilyId): ToolFamilyDefinition =>
  TOOL_FAMILY_DEFINITIONS[familyId]
