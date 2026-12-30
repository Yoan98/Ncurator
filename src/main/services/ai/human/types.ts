import type { StructuredToolInterface } from '@langchain/core/tools'
import type { BaseMessage, HumanMessage } from '@langchain/core/messages'
import type { ChatMessageImageRef } from '../../../../shared/types'
import type { z } from 'zod/v4'
import type { AiToolFamilyId } from './tools/types'
import type { RuntimeToolsetId as RegisteredRuntimeToolsetId } from '../../../../shared/runtimeCapabilities'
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
  toolCallResultSchema,
  humanDispatchItemSchema
} from './schema'

export type RuntimeToolsetId = RegisteredRuntimeToolsetId

export type HumanRoundThought = z.infer<typeof humanRoundThoughtSchema>
export type HumanNextAction = z.infer<typeof humanNextActionSchema>
export type HumanDispatchItem = z.infer<typeof humanDispatchItemSchema>
export type HumanPlanItem = z.infer<typeof humanPlanItemSchema>
export type DeliveryGuidanceItem = z.infer<typeof deliveryGuidanceItemSchema>
export type BrainEvidenceReference = z.infer<typeof brainEvidenceReferenceSchema>
export type HumanReference = z.infer<typeof humanReferenceSchema>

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
  loadableToolsetKey?: string
  toolCallCount: number
  pdfHitPages?: Map<string, number | null>
  messages?: BaseMessage[]
  conversationProjection?: {
    pendingToolCallIds: Set<string>
    pendingImages: ChatMessageImageRef[]
  }
  currentUserMessageIndex?: number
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
