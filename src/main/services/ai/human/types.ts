import type { StructuredToolInterface } from '@langchain/core/tools'
import type { BaseMessage, HumanMessage } from '@langchain/core/messages'
import type { ChatMessageImageRef } from '../../../../shared/types'
import type { z } from 'zod/v4'
import type { AiToolFamilyId } from './tools/types'
import type { RuntimeToolsetId as RegisteredRuntimeToolsetId } from '../../../../shared/runtimeCapabilities'
import { HUMAN_STEP_ACTIONS, HUMAN_STEP_RESULT_STATUSES } from './constants'
import {
  humanRoundThoughtSchema,
  humanNextActionSchema,
  deliveryGuidanceItemSchema,
  humanPlanItemSchema,
  humanToolsetLoadingOutcomeSchema,
  humanResultSchema,
  humanStateContractSchema,
  humanTaskInputSchema,
  humanTaskOutputSchema,
  humanTraceStepSchema,
  brainEvidenceReferenceSchema,
  humanReferenceSchema,
  toolsetDefinitionBaseSchema,
  toolCallResultSchema,
  humanDispatchItemSchema
} from './schema'
import { toolResourceContextSchema } from './toolSchemas'

export type RuntimeToolsetId = RegisteredRuntimeToolsetId
export type HumanStepAction = (typeof HUMAN_STEP_ACTIONS)[number]
export type HumanStepResultStatus = (typeof HUMAN_STEP_RESULT_STATUSES)[number]

export type ToolPromptSpec = {
  name: string
  description: string
}

export type ToolsetDefinition = z.infer<typeof toolsetDefinitionBaseSchema>

export type HumanRoundThought = z.infer<typeof humanRoundThoughtSchema>
export type HumanNextAction = z.infer<typeof humanNextActionSchema>
export type HumanDispatchItem = z.infer<typeof humanDispatchItemSchema>
export type HumanPlanItem = z.infer<typeof humanPlanItemSchema>
export type DeliveryGuidanceItem = z.infer<typeof deliveryGuidanceItemSchema>
export type BrainEvidenceReference = z.infer<typeof brainEvidenceReferenceSchema>
export type HumanReference = z.infer<typeof humanReferenceSchema>

export type ToolResourceContext = z.infer<typeof toolResourceContextSchema>
export type ToolCallResult = z.infer<typeof toolCallResultSchema>
export type HumanToolsetLoadingOutcome = z.infer<typeof humanToolsetLoadingOutcomeSchema>
export type HumanResult = z.infer<typeof humanResultSchema>
export type HumanTraceStep = z.infer<typeof humanTraceStepSchema>
export type HumanTaskInput = z.infer<typeof humanTaskInputSchema>
export type HumanTaskOutput = z.infer<typeof humanTaskOutputSchema>
export type HumanState = z.infer<typeof humanStateContractSchema>

export type HumanRuntimeCache = {
  familyToolsets: Partial<Record<AiToolFamilyId, StructuredToolInterface[]>>
  toolsetTools: Partial<Record<RuntimeToolsetId, StructuredToolInterface[]>>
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
