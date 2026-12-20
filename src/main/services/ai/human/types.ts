import type { StructuredToolInterface } from '@langchain/core/tools'
import type { BaseMessage, HumanMessage } from '@langchain/core/messages'
import type { ChatMessageImageRef } from '../../../../shared/types'
import type { z } from 'zod/v4'
import type { AiToolFamilyId } from './tools/types'
import type { DocxToolRuntime } from './tools/docx/runtime'
import type { PdfToolRuntime } from './tools/pdf/runtime'
import type { PptToolRuntime } from './tools/ppt/types'
import type { ExcelToolRuntime } from './tools/excel/types'
import type { RuntimeToolsetId as RegisteredRuntimeToolsetId } from '../../../../shared/runtimeCapabilities'
import {
  HUMAN_ROUND_EXECUTION_KINDS,
  HUMAN_TOOLSET_SOURCES,
  HUMAN_STATUSES,
  HUMAN_STAGES,
  HUMAN_STEP_ACTIONS,
  HUMAN_STEP_RESULT_STATUSES
} from './constants'
import {
  humanRoundThoughtSchema,
  humanNextActionSchema,
  deliveryGuidanceItemSchema,
  humanPlanItemSchema,
  humanPlanItemStatusSchema,
  humanExecutionSchema,
  humanToolsetLoadingOutcomeSchema,
  humanResultSchema,
  humanStateContractSchema,
  humanTaskInputSchema,
  humanTaskOutputSchema,
  humanTraceStepSchema,
  brainEvidenceReferenceSchema,
  humanReferenceSchema,
  fileChangesSummarySchema,
  fileChangeSummaryItemSchema,
  toolsetDefinitionBaseSchema,
  toolCallParamSchema,
  toolCallResultSchema,
  handCallsSchema,
  humanDispatchItemSchema,
  humanCompactionBlockSchema
} from './schema'
import { toolResourceContextSchema } from './toolSchemas'

export type RuntimeToolsetId = RegisteredRuntimeToolsetId
export type HumanStage = (typeof HUMAN_STAGES)[number]
export type HumanStatus = (typeof HUMAN_STATUSES)[number]
export type HumanStepAction = (typeof HUMAN_STEP_ACTIONS)[number]
export type HumanStepResultStatus = (typeof HUMAN_STEP_RESULT_STATUSES)[number]
export type HumanToolsetSource = (typeof HUMAN_TOOLSET_SOURCES)[number]
export type HumanRoundExecutionKind = (typeof HUMAN_ROUND_EXECUTION_KINDS)[number]

export type ToolPromptSpec = {
  name: string
  description: string
}

export type ToolsetDefinitionBase = z.infer<typeof toolsetDefinitionBaseSchema>
export type ToolsetDefinition = ToolsetDefinitionBase

export type HumanRoundThought = z.infer<typeof humanRoundThoughtSchema>
export type HumanNextAction = z.infer<typeof humanNextActionSchema>
export type HumanDispatchItem = z.infer<typeof humanDispatchItemSchema>
export type HumanPlanItemStatus = z.infer<typeof humanPlanItemStatusSchema>
export type HumanPlanItem = z.infer<typeof humanPlanItemSchema>
export type DeliveryGuidanceItem = z.infer<typeof deliveryGuidanceItemSchema>
export type BrainEvidenceReference = z.infer<typeof brainEvidenceReferenceSchema>
export type HumanReference = z.infer<typeof humanReferenceSchema>

export type ToolCallParam = z.infer<typeof toolCallParamSchema>
export type HandCallList = z.infer<typeof handCallsSchema>
export type ToolResourceContext = z.infer<typeof toolResourceContextSchema>
export type ToolCallResult = z.infer<typeof toolCallResultSchema>
export type HumanToolsetLoadingOutcome = z.infer<typeof humanToolsetLoadingOutcomeSchema>
export type HumanCompactionBlock = z.infer<typeof humanCompactionBlockSchema>
export type HumanResult = z.infer<typeof humanResultSchema>
export type HumanTraceStep = z.infer<typeof humanTraceStepSchema>
export type HumanTaskInput = z.infer<typeof humanTaskInputSchema>
export type HumanTaskOutput = z.infer<typeof humanTaskOutputSchema>
export type HumanExecution = z.infer<typeof humanExecutionSchema>
export type HumanState = z.infer<typeof humanStateContractSchema>
export type FileChangeSummaryItem = z.infer<typeof fileChangeSummaryItemSchema>
export type FileChangesSummary = z.infer<typeof fileChangesSummarySchema>

export type HumanRuntimeCache = {
  familyToolsets: Partial<Record<AiToolFamilyId, StructuredToolInterface[]>>
  toolsetTools: Partial<Record<RuntimeToolsetId, StructuredToolInterface[]>>
  docxRuntime?: DocxToolRuntime
  pdfRuntime?: PdfToolRuntime
  pptRuntime?: PptToolRuntime
  excelRuntime?: ExcelToolRuntime
  toolCallCount: number
  messages?: BaseMessage[]
  conversationProjection?: {
    pendingToolCallIds: Set<string>
    pendingImages: ChatMessageImageRef[]
  }
  currentUserMessageIndex?: number
  previousTerminalRejection?: boolean
  currentUserLogAppended?: boolean
  workspaceInstructions?: {
    checked: true
    message?: HumanMessage
  }
  currentState?: HumanState
  lastBrainInputTokens?: number
  lastBrainMessageTokenEstimate?: number
  postCompactionNeedsFreshBrainUsage?: boolean
  lastBrainUsageUnavailable?: boolean
}
