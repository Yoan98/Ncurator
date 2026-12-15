import type { AiToolFamilyId, ToolFamilyDefinition } from './types'
import { docxToolFamily } from './docx'
import { excelToolFamily } from './excel'
import { imageGenerationToolFamily } from './imageGeneration'
import { videoEditingToolFamily } from './videoEditing'
import { pdfToolFamily } from './pdf'
import { pptToolFamily } from './ppt'
import { buildKbCapabilityTools } from './kb/retrievalTools'
import { terminalToolFamily } from './terminal'
import { textFileToolFamily } from './textFile'
import { computerUseToolFamily } from './computerUse'
import { webToolFamily } from './web'
import { agentControlToolFamily } from './agentControl'
import { scheduledTasksToolFamily } from './scheduledTasks'
import { skillManagementToolFamily } from './skillManagement'

export const kbToolFamily: ToolFamilyDefinition = {
  familyId: 'kb',
  buildTools: ({ ctx, runId, taskId }) => buildKbCapabilityTools({ ctx, runId, taskId })
}

export const TOOL_FAMILY_DEFINITIONS: Record<AiToolFamilyId, ToolFamilyDefinition> = {
  terminal: terminalToolFamily,
  'text-file': textFileToolFamily,
  kb: kbToolFamily,
  docx: docxToolFamily,
  pdf: pdfToolFamily,
  ppt: pptToolFamily,
  excel: excelToolFamily,
  web: webToolFamily,
  'computer-use': computerUseToolFamily,
  'image-generation': imageGenerationToolFamily,
  'video-editing': videoEditingToolFamily,
  'agent-control': agentControlToolFamily,
  'scheduled-tasks': scheduledTasksToolFamily,
  'skill-management': skillManagementToolFamily
}

export const getToolFamilyDefinition = (familyId: AiToolFamilyId): ToolFamilyDefinition =>
  TOOL_FAMILY_DEFINITIONS[familyId]
