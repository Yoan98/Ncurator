import type {
  HumanRoundThought,
  RuntimeToolsetId
} from '../../../../src/main/services/ai/human/types'
import type { AiArtifactRef, AiRunEvent, JsonObject, JsonValue } from '../../../../src/shared/types'

export const filterAiRunEventsByType = <TType extends AiRunEvent['type']>(
  events: readonly AiRunEvent[],
  type: TType
): Extract<AiRunEvent, { type: TType }>[] =>
  events.filter((event): event is Extract<AiRunEvent, { type: TType }> => event.type === type)

export const collectTerminalReviewCommandIds = (userMessage: string): string[] =>
  Array.from(userMessage.matchAll(/命令 ID：([^\s]+)/gu), (match) => match[1])

export const summarizeHumanSteps = (events: readonly AiRunEvent[]): string[] =>
  filterAiRunEventsByType(events, 'human_step').map((event) => {
    const stage = event.stage || 'unknown'
    return `${stage}:${event.action}`
  })

const buildThoughtMetadata = (input: { summary: string }): HumanRoundThought => ({
  text: input.summary
})

export const buildLoadToolsetsDecision = (input: {
  toolsetNames: RuntimeToolsetId[]
  summary: string
}): JsonObject => ({
  thought: buildThoughtMetadata(input),
  nextAction: {
    action: 'toolset_loading',
    wantLoadToolsetNames: input.toolsetNames
  }
})

export const buildToolDecision = (input: {
  toolName: string
  args: JsonObject
  summary: string
}): JsonObject => ({
  thought: buildThoughtMetadata(input),
  nextAction: {
    action: 'hand',
    calls: [
      {
        toolName: input.toolName,
        args: input.args
      }
    ]
  }
})

export const buildCompleteTaskDecision = (input: {
  summary: string
  deliveryMarkdown?: string
}): JsonObject => ({
  thought: {
    text: input.deliveryMarkdown || input.summary
  },
  nextAction: {
    action: 'deliver'
  }
})

export const filterToolCallResultEventsByName = (
  events: readonly AiRunEvent[],
  toolName: string
): Extract<AiRunEvent, { type: 'tool_call_result' }>[] =>
  filterAiRunEventsByType(events, 'tool_call_result').filter((event) => event.toolName === toolName)

export const filterToolCallStartedEventsByName = (
  events: readonly AiRunEvent[],
  toolName: string
): Extract<AiRunEvent, { type: 'tool_call_started' }>[] =>
  filterAiRunEventsByType(events, 'tool_call_started').filter(
    (event) => event.toolName === toolName
  )

export const collectStartedToolInputs = (
  events: readonly AiRunEvent[],
  toolName: string
): JsonObject[] => filterToolCallStartedEventsByName(events, toolName).map((event) => event.input as JsonObject)

export const collectStartedToolStringArgs = (
  events: readonly AiRunEvent[],
  toolName: string,
  argName: string
): string[] =>
  collectStartedToolInputs(events, toolName)
    .map((input) => input[argName])
    .filter((value): value is string => typeof value === 'string')

// Any SDK can be imported by any of the four commands. A single script may
// read the source, edit multiple files and verify them before exiting.
export function usedDocumentEngine(
  events: readonly AiRunEvent[],
  engine: 'ppt' | 'word' | 'excel' | 'pdf'
): boolean {
  const successes = new Set(
    filterAiRunEventsByType(events, 'tool_call_result')
      .filter((event) => {
        if (event.toolName !== 'terminal_run' || !event.result?.ok) return false
        const data = event.result.data
        return !!data && typeof data === 'object' && 'exitCode' in data && data.exitCode === 0
      })
      .map((event) => event.toolCallId)
  )
  return filterAiRunEventsByType(events, 'tool_call_started').some((event) => {
    const command = 'command' in event.input ? event.input.command : undefined
    if (!successes.has(event.toolCallId) || typeof command !== 'string') return false
    return [
      ...command.matchAll(
        /\bncurator-(word|excel|ppt|pdf)(?:\.cmd)?\s+(inspect|render|run|check)\b/gu
      )
    ].some(
      ([, name, action]) =>
        name === engine ||
        (action === 'run' &&
          (command.includes('@ncurator/' + engine) ||
            filterAiRunEventsByType(events, 'file_artifact').some(
              (e) => e.capability === (engine === 'word' ? 'docx' : engine) && !!e.applyId
            )))
    )
  })
}

export const wordChanges = (events: readonly AiRunEvent[]) =>
  filterAiRunEventsByType(events, 'file_artifact').filter(
    (e) => e.capability === 'docx' && e.applyId
  )

export const hasKbToolCall = (events: readonly AiRunEvent[]): boolean =>
  filterAiRunEventsByType(events, 'tool_call_result').some((event) =>
    event.toolName.startsWith('kb_')
  )

export const hasDocxApplyArtifact = (artifacts: readonly AiArtifactRef[] | undefined): boolean =>
  Array.isArray(artifacts) &&
  artifacts.some(
    (artifact) =>
      artifact.kind === 'file' &&
      artifact.capability === 'docx' &&
      typeof artifact.applyId === 'string' &&
      artifact.applyId.length > 0
  )

export const countDocxApplyArtifacts = (artifacts: readonly AiArtifactRef[] | undefined): number =>
  Array.isArray(artifacts)
    ? artifacts.filter(
        (artifact) =>
          artifact.kind === 'file' &&
          artifact.capability === 'docx' &&
          typeof artifact.applyId === 'string' &&
          artifact.applyId.length > 0
      ).length
    : 0

export const hasDocxFileArtifact = (artifacts: readonly AiArtifactRef[] | undefined): boolean =>
  Array.isArray(artifacts) &&
  artifacts.some((artifact) => artifact.kind === 'file' && artifact.capability === 'docx')

export const hasDocxApplyArtifactEvent = (events: readonly AiRunEvent[]): boolean =>
  filterAiRunEventsByType(events, 'file_artifact').some(
    (event) =>
      event.capability === 'docx' && typeof event.applyId === 'string' && event.applyId.length > 0
  )

export const hasDocxDeliveryEvidence = (input: {
  artifacts?: readonly AiArtifactRef[]
  events: readonly AiRunEvent[]
}): boolean =>
  (hasDocxFileArtifact(input.artifacts) && hasDocxApplyArtifact(input.artifacts)) ||
  hasDocxApplyArtifactEvent(input.events)

export const countDocxFileArtifacts = (artifacts: readonly AiArtifactRef[] | undefined): number =>
  Array.isArray(artifacts)
    ? artifacts.filter((artifact) => artifact.kind === 'file' && artifact.capability === 'docx')
        .length
    : 0

const isPromptJsonEmptyResponseError = (error: unknown): boolean =>
  error instanceof Error && error.message.includes('prompt_json_empty_response')

export const runWithStructuredOutputRetry = async (
  action: () => Promise<void>,
  maxAttempts = 2
): Promise<void> => {
  let lastError: unknown = null
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      await action()
      return
    } catch (error) {
      lastError = error
      if (!isPromptJsonEmptyResponseError(error) || attempt >= maxAttempts) {
        throw error
      }
    }
  }
  throw lastError
}

export const readToolCallResultData = <TValue extends JsonValue>(
  events: readonly AiRunEvent[],
  toolName: string,
  index = -1
): TValue => {
  const matches = filterToolCallResultEventsByName(events, toolName)
  const resolvedIndex = index < 0 ? matches.length + index : index
  const event = matches[resolvedIndex]
  if (!event) {
    throw new Error(`tool_call_result not found for ${toolName} at index ${String(index)}`)
  }
  if (event.result?.data === undefined) {
    throw new Error(`tool_call_result data missing for ${toolName} at index ${String(index)}`)
  }
  return event.result.data as TValue
}

export const readLatestToolResultDataFromEvents = <TValue>(
  events: readonly AiRunEvent[],
  toolName: string
): TValue => {
  const event = filterToolCallResultEventsByName(events, toolName).at(-1)
  if (!event?.result?.data) {
    throw new Error(`tool result data missing for ${toolName}`)
  }
  return event.result.data as TValue
}

export const collectToolErrorMessages = (
  events: readonly AiRunEvent[],
  toolName?: string
): string[] =>
  filterAiRunEventsByType(events, 'tool_call_result')
    .filter((event) => (toolName ? event.toolName === toolName : true))
    .map((event) => {
      const data = event.result?.data
      return data && typeof data === 'object' && !Array.isArray(data) ? data.error : undefined
    })
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)

export function runUsedSelectedFile(
  events: readonly AiRunEvent[],
  runId: string,
  fileName: string
) {
  const scoped = events.filter((e) => e.runId === runId)
  return (
    !!fileName &&
    usedDocumentEngine(scoped, 'word') &&
    scoped.some(
      (e) =>
        (e.type === 'tool_call_started' || e.type === 'tool_call_result') &&
        JSON.stringify(e).includes(fileName)
    )
  )
}
