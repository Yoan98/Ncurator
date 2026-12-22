import type { AiRunState } from '../types'

type RunIdentity = Pick<AiRunState, 'runId' | 'partnerId' | 'input'>

type DeliveredRun = RunIdentity & { finalArtifacts?: AiRunState['finalArtifacts'] }

const runFields = (
  { runId, partnerId, input }: RunIdentity,
  finalArtifacts: AiRunState['finalArtifacts'] = []
) => ({
  runId,
  partnerId,
  input,
  finalArtifacts
})

export const createCompletedAiRunState = (
  input: DeliveredRun & { finalDeliveryMarkdown: string }
): AiRunState => ({
  ...runFields(input, input.finalArtifacts),
  status: 'completed',
  finalDeliveryMarkdown: input.finalDeliveryMarkdown
})

export const createContinuedAiRunState = (input: DeliveredRun): AiRunState => ({
  ...runFields(input, input.finalArtifacts),
  status: 'continued'
})

export const createCancelledAiRunState = (input: RunIdentity): AiRunState => ({
  ...runFields(input),
  status: 'cancelled',
  error: '已取消',
  failureCode: 'user_cancelled'
})

export const createFailedAiRunState = (
  input: RunIdentity & {
    error: string
    failureRawMessage?: string
    failureSource: NonNullable<AiRunState['failureSource']>
    failureHttpStatus?: number
    failureProviderCode?: string
    failureCode?: AiRunState['failureCode']
  }
): AiRunState => ({
  ...runFields(input),
  status: 'failed',
  error: input.error,
  failureRawMessage: input.failureRawMessage,
  failureSource: input.failureSource,
  failureHttpStatus: input.failureHttpStatus,
  failureProviderCode: input.failureProviderCode,
  failureCode: input.failureCode
})
