import { z } from 'zod/v4'
import { AI_FILE_CHANGE_CAPABILITIES } from '../../../shared/types'
import type { AiArtifactRef, AiRunFailureCode, AiRunFailureSource } from '../../../shared/types'
import { AI_RUN_STATUSES } from './constants'

export const aiArtifactRefSchema: z.ZodType<AiArtifactRef> = z.object({
  kind: z.literal('file'),
  capability: z.enum(AI_FILE_CHANGE_CAPABILITIES),
  path: z.string().min(1),
  fileName: z.string().min(1),
  operation: z.enum(['created', 'updated', 'deleted', 'renamed']),
  applyId: z.string().min(1).optional()
})

export const aiRunStateContractSchema = z.object({
  needsParent: z.boolean().optional(),
  runId: z.string(),
  partnerId: z.string(),
  status: z.enum(AI_RUN_STATUSES),
  input: z.string(),
  error: z.string().optional(),
  failureRawMessage: z.string().optional(),
  failureSource: z.custom<AiRunFailureSource>().optional(),
  failureHttpStatus: z.number().int().optional(),
  failureProviderCode: z.string().optional(),
  failureCode: z.custom<AiRunFailureCode>().optional(),
  finalDeliveryMarkdown: z.string().optional(),
  finalArtifacts: z.array(aiArtifactRefSchema)
})
