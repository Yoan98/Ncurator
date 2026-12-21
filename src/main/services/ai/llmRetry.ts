import { AI_LLM_CALL_RETRY_INTERVAL_MS } from './constants'
import type { ProviderFailureCode } from './providerFailure'
import { isLlmOutputError, isSystemSuspendInterruption, LlmProviderError } from './errors'
import { normalizeStructuredOutputError } from './structuredOutput'
import { createCancelledError, isCancelledError } from './utils/runFailure'

export type LlmErrorClassification = 'fatal' | 'retryable' | 'unknown'

/** Classifiers only decide whether a failed attempt may retry; the retry loop owns the wait interval. */
export type LlmRetryDecision = {
  retryable: boolean
  message: string
}

const FATAL_STATUS_CODES = new Set([401, 402, 403])
const RETRYABLE_STATUS_CODES = new Set([408, 429, 500, 502, 503, 504])
const FATAL_ERROR_CODES = new Set([
  'invalid_api_key',
  'insufficient_balance',
  'quota_exceeded',
  'invalid_authentication',
  'authentication_error'
])
const RETRYABLE_ERROR_CODES = new Set([
  'rate_limit_exceeded',
  'timeout',
  'request_timeout',
  'server_error',
  'service_unavailable',
  'invalid_output',
  'resource_exhausted'
])

const TRANSPORT_CONSTRUCTOR_NAMES = new Set(['APIConnectionError', 'APIConnectionTimeoutError'])

const normalizeSignal = (value: string | undefined): string | undefined => {
  if (!value) return undefined
  const normalized = value.trim()
  return normalized ? normalized.toLowerCase() : undefined
}

const readCause = (error: unknown): unknown =>
  error && typeof error === 'object' && 'cause' in error ? error.cause : undefined

const readConstructorName = (error: unknown): string => {
  if (!error || typeof error !== 'object') return ''
  const name = (error as { constructor?: { name?: unknown } }).constructor?.name
  return typeof name === 'string' ? name : ''
}

const readErrorName = (error: unknown): string =>
  error && typeof error === 'object' && 'name' in error ? String(error.name || '') : ''

const isTransportErrorNode = (error: unknown): boolean => {
  const constructorName = readConstructorName(error)
  if (constructorName && TRANSPORT_CONSTRUCTOR_NAMES.has(constructorName)) return true
  return readErrorName(error) === 'TimeoutError'
}

export const isLlmTransportError = (error: unknown): boolean =>
  isTransportErrorNode(error) || isTransportErrorNode(readCause(error))

export const classifyLlmErrorKind = (error: unknown): LlmErrorClassification => {
  const info = normalizeStructuredOutputError(error)
  const normalizedCode = normalizeSignal(info.code)
  const normalizedType = normalizeSignal(info.type)

  if (
    (info.status !== undefined && FATAL_STATUS_CODES.has(info.status)) ||
    (normalizedCode && FATAL_ERROR_CODES.has(normalizedCode)) ||
    normalizedType === 'authentication_error'
  ) {
    return 'fatal'
  }

  if (
    (info.status !== undefined && RETRYABLE_STATUS_CODES.has(info.status)) ||
    (normalizedCode && RETRYABLE_ERROR_CODES.has(normalizedCode)) ||
    isLlmTransportError(error)
  ) {
    return 'retryable'
  }

  return 'unknown'
}

export const classifyLlmRetry = (error: unknown): LlmRetryDecision => {
  const info = normalizeStructuredOutputError(error)
  const message = info.message || 'unknown'

  // A system suspend is an external interruption, not a model failure.
  if (isSystemSuspendInterruption(error)) {
    return { retryable: false, message }
  }

  // Do not trust LlmProviderError.retryable; always reclassify from signals.
  if (isCancelledError(error)) {
    return { retryable: false, message }
  }

  if (isLlmOutputError(error) && error.retryable) {
    return { retryable: true, message }
  }

  const kind = classifyLlmErrorKind(error)
  if (kind !== 'retryable') {
    return { retryable: false, message }
  }

  return { retryable: true, message }
}

// The managed transport uses this error only for a verified gateway rejection before admission.
// Neither request was accepted, so the same requestId can be retried without duplicating work or charges.
export class ManagedAdmissionRejection extends LlmProviderError {
  constructor(
    providerCode: Extract<ProviderFailureCode, 'model_concurrency_limited' | 'settlement_in_progress'>,
    message: string
  ) {
    super({
      message,
      httpStatus: providerCode === 'model_concurrency_limited' ? 429 : 409,
      providerCode,
      retryable: true
    })
    this.name = 'ManagedAdmissionRejection'
  }
}

// A new requestId may be replayed only after the previous execution is
// definitively finished. Accepted/in-flight settlement states must be recovered
// instead of replayed; billing is a display/cost fact, not a retry gate.
export const NON_REPLAYABLE_MANAGED_CODES = new Set([
  'settlement_pending',
  'settlement_in_progress',
  'client_disconnected'
])

export const classifyManagedLlmRetry = (error: unknown): LlmRetryDecision => {
  if (isSystemSuspendInterruption(error)) {
    return { retryable: false, message: error.message }
  }
  let cause = error
  for (let depth = 0; cause && depth < 5; depth++, cause = readCause(cause)) {
    if (cause instanceof ManagedAdmissionRejection) {
      return { retryable: true, message: cause.message }
    }
    if (cause instanceof LlmProviderError) {
      if (cause.providerCode && NON_REPLAYABLE_MANAGED_CODES.has(cause.providerCode)) {
        return { retryable: false, message: cause.message }
      }
      if (cause.retryable) {
        return { retryable: true, message: cause.message }
      }
      return { retryable: false, message: cause.message }
    }
  }
  return { retryable: false, message: normalizeStructuredOutputError(error).message }
}

/**
 * Single wait policy for every automatic LLM retry. The attempt loop and UI own
 * retry counts and presentation; classifiers only decide retryability.
 */
export const waitForLlmRetry = async (signal?: AbortSignal): Promise<void> => {
  if (signal?.aborted) throw createCancelledError()
  await new Promise<void>((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(createCancelledError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, AI_LLM_CALL_RETRY_INTERVAL_MS)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

export const runLlmAttempts = async <T>(input: {
  /** Max automatic retries after the first failure. */
  maxRetries: number
  signal?: AbortSignal
  classifyRetry?: (error: unknown) => LlmRetryDecision
  execute: (retryCount: number) => Promise<T>
  onRetry?: (failure: LlmAttemptFailure) => void
  /** Final attempt after retries are disabled or exhausted, before the failure is thrown. */
  onFinalFailure?: (failure: LlmAttemptFailure) => void
  /** Maps the thrown failure after onFinalFailure (for example to a provider failure). */
  finalizeFailure?: (failure: LlmAttemptFailure) => unknown
}): Promise<T> => {
  const maxRetries = Math.max(0, Math.floor(input.maxRetries || 0))
  let retryCount = 0
  for (;;) {
    try {
      return await input.execute(retryCount)
    } catch (error) {
      const retry = input.classifyRetry?.(error) || {
        retryable: false,
        message: error instanceof Error && error.message.trim() ? error.message.trim() : String(error || 'unknown')
      }
      if (!retry.retryable || retryCount >= maxRetries) {
        const failure = { error, retryCount, maxRetries, decision: retry }
        input.onFinalFailure?.(failure)
        throw input.finalizeFailure ? input.finalizeFailure(failure) : error
      }
      retryCount += 1
      input.onRetry?.({ error, retryCount, maxRetries, decision: retry })
      await waitForLlmRetry(input.signal)
    }
  }
}

export type LlmAttemptFailure = {
  error: unknown
  retryCount: number
  maxRetries: number
  decision: LlmRetryDecision
}
