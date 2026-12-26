import {
  AIMessage,
  AIMessageChunk,
  HumanMessage,
  SystemMessage,
  collapseToolCallChunks,
  type BaseMessage,
  type ToolCallChunk
} from '@langchain/core/messages'
import type { RunnableConfig } from '@langchain/core/runnables'
import type { StructuredToolInterface } from '@langchain/core/tools'
import { z } from 'zod/v4'
import { createChatModel } from '../llm/chatModel'
import { normalizeJsonObject, normalizeLlmUsage } from '../llm/usage'
import { resolveLlmProviderKind } from '../../../shared/llmProvider'
import type {
  AiLlmUsage,
  AiLlmStreamingMode,
  BrainContextBudgetSnapshot,
  JsonObject,
  LLMConfig,
  LlmRuntimeConfig,
  LlmProviderKind
} from '../../../shared/types'
import type { AiEventDispatchContext } from './types'
import { AI_LLM_CALL_IDLE_TIMEOUT_MS, AI_LLM_CALL_MAX_RETRY_ATTEMPTS } from './constants'
import { LlmProviderError, SystemSuspendInterruption, toLlmOutputError } from './errors'
import { classifyLlmRetry, classifyManagedLlmRetry } from './llmRetry'
import { providerFailure } from './providerFailure'
import { SYSTEM_SUSPEND_INTERRUPT_THRESHOLD_MS, systemSuspendMonitor } from '../app/systemSuspend'
import { forManagedInvocation, isManagedModelConfigId } from '../officialApi/managedModel'
import {
  extractTextContent,
  parsePromptJsonOutput,
  serializeMessageContentForTelemetry
} from './structuredOutput'
import {
  runLlmCallWithActivity,
  type LlmCallExecutionResult,
  type LlmCallStreamObserver,
  type PendingLlmRetries
} from './utils/structuredChatActivity'
import { serializeChatToolsRequestWire } from './utils/llmRequestWire'

type TextMessage = {
  content: unknown
  additional_kwargs?: Record<string, unknown>
  response_metadata?: Record<string, unknown>
  usage_metadata?: Record<string, unknown>
}

type TextRunnable = {
  invoke: (
    input: Array<SystemMessage | HumanMessage>,
    config?: Partial<RunnableConfig>
  ) => Promise<TextMessage>
  stream: (
    input: Array<SystemMessage | HumanMessage>,
    config?: Partial<RunnableConfig>
  ) => Promise<AsyncIterable<TextMessage>>
  withConfig: (config: Record<string, unknown>) => TextRunnable
  bindTools?: (tools: StructuredToolInterface[]) => TextRunnable
}

type BaseLlmInvocationInput = {
  caller: string
  cfg: LlmRuntimeConfig
  schemaName: string
  system: string
  user: string
  temperature?: number
  streamingMode: AiLlmStreamingMode
  observer?: LlmCallStreamObserver
  signal?: AbortSignal
  /** 收到有效模型输出（正文/推理/工具分片）时回调，用于重置空闲看门狗计时。 */
  onActivity?: () => void
}

export type AiLlmTextInvocationInput = BaseLlmInvocationInput

type AiLlmStructuredDriverInput = BaseLlmInvocationInput & {
  schema: z.ZodType<Record<string, unknown>>
  retryOutputErrors?: boolean
}

export type AiLlmTextDriverResult = {
  output: string
  rawText?: string
  streamed?: boolean
  usage?: AiLlmUsage
  responseMetadata?: JsonObject
  usageMetadata?: JsonObject
}

export type AiLlmTextMessagesDriverInput = {
  caller: string
  cfg: LlmRuntimeConfig
  schemaName: string
  messages: BaseMessage[]
  tools?: StructuredToolInterface[]
  temperature?: number
  streamingMode: AiLlmStreamingMode
  observer?: LlmCallStreamObserver
  signal?: AbortSignal
  onActivity?: () => void
}

export type AiLlmStructuredDriverResult = {
  output: Record<string, unknown>
  rawText?: string
  streamed?: boolean
  usage?: AiLlmUsage
  responseMetadata?: JsonObject
  usageMetadata?: JsonObject
}

export type AiLlmDriver = {
  chatStructured?: (input: AiLlmStructuredDriverInput) => Promise<AiLlmStructuredDriverResult>
  chatText?: (input: AiLlmTextInvocationInput) => Promise<AiLlmTextDriverResult>
  chatTools?: (input: AiLlmToolCallDriverInput) => Promise<AiLlmToolCallDriverResult>
  chatMessages?: (input: AiLlmTextMessagesDriverInput) => Promise<AiLlmTextDriverResult>
}

export type AiLlmTextRequest = {
  caller: string
  taskId?: string
  signal?: AbortSignal
  schemaName: string
  system: string
  user: string
  temperature?: number
  streamingMode?: AiLlmStreamingMode
  onTextDelta?: (text: string) => void
}

export type AiLlmTextMessagesRequest = {
  caller: string
  taskId?: string
  schemaName: string
  messages: BaseMessage[]
  tools?: StructuredToolInterface[]
  temperature?: number
  streamingMode?: AiLlmStreamingMode
  onTextDelta?: (text: string) => void
}

export type AiLlmStructuredRequest<T extends Record<string, unknown>> = {
  caller: string
  taskId?: string
  schemaName: string
  system: string
  user: string
  schema: z.ZodType<T>
  temperature?: number
  streamingMode?: AiLlmStreamingMode
  contextBudgetSnapshot?: BrainContextBudgetSnapshot
  retryOutputErrors?: boolean
}

export type AiLlmToolCallDriverInput = {
  caller: string
  cfg: LlmRuntimeConfig
  schemaName: string
  messages: BaseMessage[]
  tools: StructuredToolInterface[]
  temperature?: number
  streamingMode: AiLlmStreamingMode
  observer?: LlmCallStreamObserver
  signal?: AbortSignal
  onActivity?: () => void
}

export type AiLlmToolCallDriverResult = {
  message: AIMessage
  rawText?: string
  streamed?: boolean
  usage?: AiLlmUsage
  responseMetadata?: JsonObject
  usageMetadata?: JsonObject
  finishReason?: AiLlmFinishReason
}

export type AiLlmFinishReason =
  | 'stop'
  | 'tool_calls'
  | 'length'
  | 'content_filter'
  | 'resource_exhausted'
  | 'unknown'

export type AiLlmToolCallRequest = {
  caller: string
  taskId?: string
  messages: BaseMessage[]
  tools: StructuredToolInterface[]
  temperature?: number
  streamingMode?: AiLlmStreamingMode
  onTextDelta?: (text: string) => void
  onTextReset?: () => void
  onToolCallDelta?: () => void
  contextBudgetSnapshot?: BrainContextBudgetSnapshot
}

export type AiLlmToolCallResult = {
  message: AIMessage
  usage?: AiLlmUsage
  finishReason: AiLlmFinishReason
}

export type AiLlmExecutor = {
  chatStructured: <T extends Record<string, unknown>>(
    input: AiLlmStructuredRequest<T>
  ) => Promise<{
    output: T
    usage?: AiLlmUsage
  }>
  chatText: (input: AiLlmTextRequest) => Promise<string>
  chatMessages: (input: AiLlmTextMessagesRequest) => Promise<string>
  chatTools: (input: AiLlmToolCallRequest) => Promise<AiLlmToolCallResult>
}

const resolveStreamingMode = (mode?: AiLlmStreamingMode): AiLlmStreamingMode =>
  mode === 'force_non_stream' ? 'force_non_stream' : 'force_stream'

const buildMessages = (system: string, user: string): Array<SystemMessage | HumanMessage> => [
  new SystemMessage(system),
  new HumanMessage(user)
]

/** 模型分片里是否有有效推理/正文增量（纯空帧、心跳不算）。 */
const hasReasoningDelta = (chunk: {
  content?: unknown
  additional_kwargs?: Record<string, unknown>
}): boolean => {
  const reasoning = chunk.additional_kwargs?.reasoning_content
  return typeof reasoning === 'string' && reasoning !== ''
}

const MAX_CONSECUTIVE_BLANK_STREAM_CHUNKS = 512
// 纯空白/空分片停顿阈值：小于桌面 240 秒空闲看门狗（AI_LLM_CALL_IDLE_TIMEOUT_MS），
// 让连续空分片先报 llm_stream_blank_delta_stall，而不是一直拖到空闲超时。
const MAX_CONSECUTIVE_BLANK_STREAM_MS = 120_000

const createRunnableConfig = (signal?: AbortSignal): Partial<RunnableConfig> | undefined =>
  signal ? { signal } : undefined

const createCancelledError = (): Error & { code: string } => {
  const error = new Error('已取消') as Error & { code: string }
  error.code = 'CANCELLED'
  return error
}

const listenForAbort = (signal: AbortSignal, onAbort: () => void): (() => void) => {
  signal.addEventListener('abort', onAbort, { once: true })
  if (signal.aborted) onAbort()
  return () => signal.removeEventListener('abort', onAbort)
}

/**
 * 模型调用空闲看门狗：默认 AI_LLM_CALL_IDLE_TIMEOUT_MS（240 秒），每次收到有效输出（touch）重置计时。
 * 关联：服务端 UPSTREAM_IDLE_TIMEOUT_MS=180 秒，桌面 240 秒必须大于服务端，保证连接卡住时
 * 服务端先返回明确的 upstream_timeout，桌面只在服务端连不上时兜底。
 */
export const withAbortTimeout = async <T>(input: {
  execute: (signal: AbortSignal, touch: () => void) => Promise<T>
  externalSignal?: AbortSignal
  /** 空闲看门狗时长（不是总时长）：连续多久没有 touch 才中止。 */
  timeoutMs?: number
}): Promise<T> => {
  const controller = new AbortController()
  const timeoutMs = Math.max(1, Number(input.timeoutMs || AI_LLM_CALL_IDLE_TIMEOUT_MS))
  let timeoutId: ReturnType<typeof setTimeout> | undefined
  let settled = false
  let remainingMs = timeoutMs
  let activeStartedAt = Date.now()
  let timerExpectedAt = 0
  let failReason: Error | undefined
  let rejectTimeout: ((error: unknown) => void) | undefined

  const timeoutPromise = new Promise<never>((_resolve, reject) => {
    rejectTimeout = reject
  })

  const clearTimer = (): void => {
    if (!timeoutId) return
    clearTimeout(timeoutId)
    timeoutId = undefined
  }

  const fail = (error: Error): void => {
    if (settled) return
    settled = true
    failReason = error
    clearTimer()
    controller.abort(error)
    rejectTimeout?.(error)
  }

  const scheduleTimer = (ms: number): void => {
    clearTimer()
    timerExpectedAt = Date.now() + ms
    timeoutId = setTimeout(() => {
      // A late timer means the main process did not run for that interval
      // (system sleep / App Nap), not that the model ignored the request.
      const overshootMs = Date.now() - timerExpectedAt
      fail(overshootMs >= SYSTEM_SUSPEND_INTERRUPT_THRESHOLD_MS
        ? new SystemSuspendInterruption(overshootMs, 'timer')
        : Object.assign(new Error('llm_call_timeout'), { code: 'TIMEOUT' }))
    }, Math.max(1, ms))
  }

  /** 收到有效模型输出：把空闲截止时间重置为完整 timeoutMs。 */
  const touch = (): void => {
    if (settled) return
    activeStartedAt = Date.now()
    remainingMs = timeoutMs
    if (systemSuspendMonitor.suspended) return
    scheduleTimer(timeoutMs)
  }

  const onSuspend = (): void => {
    if (settled) return
    // Freeze the active model-wait budget while the system is suspended.
    remainingMs = Math.max(0, remainingMs - (Date.now() - activeStartedAt))
    clearTimer()
  }

  const onResume = (gapMs: number): void => {
    if (settled) return
    if (gapMs >= SYSTEM_SUSPEND_INTERRUPT_THRESHOLD_MS) {
      fail(new SystemSuspendInterruption(gapMs))
      return
    }
    // A very short nap may leave the connection alive; continue with the
    // active-time budget that was left when the system suspended.
    activeStartedAt = Date.now()
    scheduleTimer(remainingMs)
  }

  const unsubscribeSuspend = systemSuspendMonitor.onSuspend(onSuspend)
  const unsubscribeResume = systemSuspendMonitor.onResume(onResume)
  const cleanupAbortListener = input.externalSignal
    ? listenForAbort(input.externalSignal, () => fail(createCancelledError()))
    : undefined

  try {
    if (settled) return await timeoutPromise
    scheduleTimer(timeoutMs)
    try {
      const result = await Promise.race([input.execute(controller.signal, touch), timeoutPromise])
      if (input.externalSignal?.aborted) throw createCancelledError()
      return result
    } catch (error) {
      // The raced execute rejects with the abort reason as well; keep the
      // classified interruption/timeout/cancel error instead of a raw AbortError.
      throw failReason ?? error
    }
  } finally {
    settled = true
    clearTimer()
    cleanupAbortListener?.()
    unsubscribeSuspend()
    unsubscribeResume()
  }
}

const nextWithAbort = async <T>(
  iterator: AsyncIterator<T>,
  signal?: AbortSignal
): Promise<IteratorResult<T>> => {
  if (!signal) return await iterator.next()
  if (signal.aborted) throw createCancelledError()
  return await new Promise<IteratorResult<T>>((resolve, reject) => {
    const onAbort = () => reject(createCancelledError())
    const stop = listenForAbort(signal, onAbort)
    void iterator.next().then(
      (result) => {
        stop()
        resolve(result)
      },
      (error) => {
        stop()
        reject(error)
      }
    )
  })
}

const iterateWithAbort = async function* <T>(
  iterable: AsyncIterable<T>,
  signal?: AbortSignal
): AsyncGenerator<T> {
  const iterator = iterable[Symbol.asyncIterator]()
  try {
    for (;;) {
      const result = await nextWithAbort(iterator, signal)
      if (result.done) return
      yield result.value
    }
  } finally {
    void iterator.return?.()?.then(
      () => undefined,
      () => undefined
    )
  }
}

const resolveConfigProviderKind = (cfg: LLMConfig): LlmProviderKind =>
  resolveLlmProviderKind({
    providerKind: cfg.providerKind,
    baseUrl: cfg.base_url
  })

const toInvocationMetadata = (input: {
  message?: TextMessage
  providerKind: LlmProviderKind
}): {
  usage: AiLlmUsage
  responseMetadata?: JsonObject
  usageMetadata?: JsonObject
} => ({
  usage: normalizeLlmUsage({
    message: input.message,
    providerKind: input.providerKind
  }),
  responseMetadata: normalizeJsonObject(input.message?.response_metadata),
  usageMetadata: normalizeJsonObject(input.message?.usage_metadata)
})

const normalizeFinishReason = (value: unknown): AiLlmFinishReason => {
  const reason = String(value || '')
    .trim()
    .toLowerCase()
  if (reason === 'stop' || reason === 'end_turn' || reason === 'completed') return 'stop'
  if (reason === 'tool_calls' || reason === 'tool_call' || reason === 'tool_use') {
    return 'tool_calls'
  }
  if (reason === 'length' || reason === 'max_tokens') return 'length'
  if (reason === 'content_filter' || reason === 'filtered') return 'content_filter'
  if (reason === 'resource_exhausted' || reason === 'resourceexhausted') {
    return 'resource_exhausted'
  }
  return 'unknown'
}

const validateToolResponse = (input: {
  explicit?: unknown
  responseMetadata?: JsonObject
  message: AIMessage
}): AiLlmFinishReason => {
  const metadata = input.responseMetadata
  const reason = normalizeFinishReason(
    input.explicit ?? metadata?.finish_reason ?? metadata?.stop_reason
  )
  if (reason === 'resource_exhausted') {
    throw new LlmProviderError({
      message: '模型服务资源暂时不可用，请稍后重试。',
      providerCode: 'resource_exhausted',
      retryable: true
    })
  }
  if (reason === 'content_filter' || reason === 'length') return reason
  // Incomplete calls still belong to the brain's argument repair path.
  const { content, tool_calls, invalid_tool_calls } = input.message
  const hasCalls = tool_calls?.length || invalid_tool_calls?.length
  if (!hasCalls && !extractTextContent(content).trim()) throw providerFailure('invalid_output')
  return reason === 'unknown' ? (hasCalls ? 'tool_calls' : 'stop') : reason
}

const streamTextFromRunnable = async (input: {
  runnable: TextRunnable
  messages: Array<SystemMessage | HumanMessage>
  observer?: LlmCallStreamObserver
  checkCancelled: () => void
  signal?: AbortSignal
  onActivity?: () => void
}): Promise<{ text: string; message?: TextMessage }> => {
  input.checkCancelled()
  const stream = await input.runnable.stream(input.messages, createRunnableConfig(input.signal))
  const chunks: string[] = []
  let lastChunk: TextMessage | undefined
  let blankChunkCount = 0
  let blankStreakStartedAt: number | undefined
  for await (const chunk of iterateWithAbort(stream, input.signal)) {
    input.checkCancelled()
    lastChunk = chunk
    // 推理增量与正文分开：只输出思考时 content 为空，但已是模型有效输出，必须重置空闲看门狗。
    if (hasReasoningDelta(chunk)) input.onActivity?.()
    const text = extractTextContent(chunk.content)
    if (!text) continue
    input.onActivity?.()
    if (text.trim()) {
      blankChunkCount = 0
      blankStreakStartedAt = undefined
    } else {
      blankChunkCount += 1
      blankStreakStartedAt ??= Date.now()
      const blankStreakMs = Date.now() - blankStreakStartedAt
      if (
        blankChunkCount > MAX_CONSECUTIVE_BLANK_STREAM_CHUNKS ||
        blankStreakMs > MAX_CONSECUTIVE_BLANK_STREAM_MS
      ) {
        throw new Error(
          [
            'llm_stream_blank_delta_stall',
            `blankChunks=${blankChunkCount}`,
            `blankMs=${blankStreakMs}`
          ].join('; ')
        )
      }
    }
    chunks.push(text)
    input.observer?.onDelta?.(text)
  }
  return { text: chunks.join(''), message: lastChunk }
}

const invokeTextFromRunnable = async (input: {
  runnable: TextRunnable
  messages: Array<SystemMessage | HumanMessage>
  checkCancelled: () => void
  signal?: AbortSignal
}): Promise<{ text: string; message: TextMessage }> => {
  input.checkCancelled()
  const response = await input.runnable.invoke(input.messages, createRunnableConfig(input.signal))
  input.checkCancelled()
  return { text: extractTextContent(response.content), message: response }
}

const createTextRunnable = (input: {
  cfg: LlmRuntimeConfig
  temperature?: number
  streaming: boolean
}): TextRunnable =>
  // 不传 timeout：整请求定时器会绕过 240 秒空闲看门狗语义（见 chatModel.ts）。
  createChatModel(input.cfg, {
    temperature: input.temperature ?? 0.2,
    streaming: input.streaming
  }) as TextRunnable

const invokeTextChat = async (input: {
  driver?: AiLlmDriver
  request: AiLlmTextInvocationInput & {
    checkCancelled: () => void
  }
}): Promise<LlmCallExecutionResult<string>> => {
  if (input.driver?.chatText) {
    const result = await input.driver.chatText(input.request)
    return {
      output: result.output,
      rawText: result.rawText ?? result.output,
      streamed: result.streamed,
      usage: result.usage,
      responseMetadata: result.responseMetadata,
      usageMetadata: result.usageMetadata
    }
  }

  const request = input.request
  const streaming = request.streamingMode === 'force_stream'
  const providerKind = resolveConfigProviderKind(request.cfg)
  const runnable = createTextRunnable({
    cfg: request.cfg,
    temperature: request.temperature,
    streaming
  })
  const messages = buildMessages(request.system, request.user)
  const response = streaming
    ? await streamTextFromRunnable({
        runnable,
        messages,
        observer: request.observer,
        checkCancelled: request.checkCancelled,
        signal: request.signal,
        onActivity: request.onActivity
      })
    : await invokeTextFromRunnable({
        runnable,
        messages,
        checkCancelled: request.checkCancelled,
        signal: request.signal
      })
  const metadata = toInvocationMetadata({
    message: response.message,
    providerKind
  })
  return {
    output: response.text,
    rawText: response.text,
    streamed: streaming,
    ...metadata
  }
}

const invokeTextMessagesChat = async (input: {
  driver?: AiLlmDriver
  request: AiLlmTextMessagesDriverInput & {
    checkCancelled: () => void
  }
}): Promise<LlmCallExecutionResult<string>> => {
  if (input.driver?.chatMessages) {
    const result = await input.driver.chatMessages(input.request)
    return {
      output: result.output,
      rawText: result.rawText ?? result.output,
      streamed: result.streamed,
      usage: result.usage,
      responseMetadata: result.responseMetadata,
      usageMetadata: result.usageMetadata
    }
  }

  const request = input.request
  const streaming = request.streamingMode === 'force_stream'
  const providerKind = resolveConfigProviderKind(request.cfg)
  const baseRunnable = createTextRunnable({
    cfg: request.cfg,
    temperature: request.temperature,
    streaming
  })
  // 需要共享 prompt 缓存的调用会传入与 brain 相同的 tools，
  // 使工具描述被渲染进 prompt 从而命中 DeepSeek 的 KV 缓存前缀，同时保持流式输出。
  const runnable =
    request.tools && request.tools.length > 0 && baseRunnable.bindTools
      ? baseRunnable.bindTools(request.tools)
      : baseRunnable
  const response = streaming
    ? await streamTextFromRunnable({
        runnable,
        messages: request.messages as Array<SystemMessage | HumanMessage>,
        observer: request.observer,
        checkCancelled: request.checkCancelled,
        signal: request.signal,
        onActivity: request.onActivity
      })
    : await invokeTextFromRunnable({
        runnable,
        messages: request.messages as Array<SystemMessage | HumanMessage>,
        checkCancelled: request.checkCancelled,
        signal: request.signal
      })
  const metadata = toInvocationMetadata({
    message: response.message,
    providerKind
  })
  return {
    output: response.text,
    rawText: response.text,
    streamed: streaming,
    ...metadata
  }
}

const invokeStructuredChatCore = async (input: {
  driver?: AiLlmDriver
  request: AiLlmStructuredDriverInput & {
    checkCancelled: () => void
  }
}): Promise<LlmCallExecutionResult<Record<string, unknown>>> => {
  if (input.driver?.chatStructured) {
    const result = await input.driver.chatStructured(input.request)
    return {
      output: result.output,
      rawText: result.rawText,
      streamed: result.streamed,
      usage: result.usage,
      responseMetadata: result.responseMetadata,
      usageMetadata: result.usageMetadata
    }
  }

  const request = input.request
  const streaming = request.streamingMode === 'force_stream'
  const providerKind = resolveConfigProviderKind(request.cfg)
  const runnable = createTextRunnable({
    cfg: request.cfg,
    temperature: request.temperature,
    streaming
  })
  const messages = buildMessages(request.system, request.user)
  const response = streaming
    ? await streamTextFromRunnable({
        runnable,
        messages,
        observer: request.observer,
        checkCancelled: request.checkCancelled,
        signal: request.signal,
        onActivity: request.onActivity
      })
    : await invokeTextFromRunnable({
        runnable,
        messages,
        checkCancelled: request.checkCancelled,
        signal: request.signal
      })
  const metadata = toInvocationMetadata({
    message: response.message,
    providerKind
  })
  let output: Record<string, unknown>
  try {
    output = parsePromptJsonOutput(response.text)
  } catch (error) {
    throw toLlmOutputError(error, response.text, request.retryOutputErrors)
  }
  return {
    output,
    rawText: response.text,
    streamed: streaming,
    ...metadata
  }
}

type ToolCallingModel = {
  bindTools: (tools: StructuredToolInterface[]) => {
    invoke: (input: BaseMessage[], config?: Partial<RunnableConfig>) => Promise<AIMessage>
    stream: (
      input: BaseMessage[],
      config?: Partial<RunnableConfig>
    ) => Promise<AsyncIterable<AIMessageChunk>>
  }
}

const streamToolCallingCore = async (input: {
  request: AiLlmToolCallDriverInput
  checkCancelled: () => void
}): Promise<LlmCallExecutionResult<AIMessage>> => {
  const request = input.request
  const providerKind = resolveConfigProviderKind(request.cfg)
  const runnable = createChatModel(request.cfg, {
    temperature: request.temperature ?? 0.2,
    streaming: true
  }) as ToolCallingModel
  const bound = runnable.bindTools(request.tools)
  const stream = await bound.stream(request.messages, createRunnableConfig(request.signal))
  const textChunks: string[] = []
  const toolCallChunks: ToolCallChunk[] = []
  let lastChunk: AIMessageChunk | undefined
  let finish: string | undefined
  for await (const chunk of iterateWithAbort(stream, request.signal)) {
    input.checkCancelled()
    lastChunk = chunk
    // Usage-only frames can follow the provider's finish frame.
    const reason = chunk.response_metadata?.finish_reason ?? chunk.response_metadata?.stop_reason
    if (typeof reason === 'string' && reason) finish = reason
    if (hasReasoningDelta(chunk)) request.onActivity?.()
    const text = extractTextContent(chunk.content)
    if (text) {
      request.onActivity?.()
      textChunks.push(text)
      request.observer?.onDelta?.(text)
    }
    if (chunk.tool_call_chunks && chunk.tool_call_chunks.length > 0) {
      request.onActivity?.()
      request.observer?.onToolCallDelta?.()
      toolCallChunks.push(...chunk.tool_call_chunks)
    }
  }
  const collapsed = collapseToolCallChunks(toolCallChunks)
  const rawText = textChunks.join('')
  const message = new AIMessage({
    content: rawText,
    tool_calls: collapsed.tool_calls,
    invalid_tool_calls: collapsed.invalid_tool_calls
  })
  const metadata = toInvocationMetadata({
    message: lastChunk,
    providerKind
  })
  const finishReason = validateToolResponse({ message, explicit: finish })
  return {
    output: message,
    rawText,
    streamed: true,
    finishReason,
    ...metadata
  }
}

const invokeToolCallingCore = async (input: {
  driver?: AiLlmDriver
  request: AiLlmToolCallDriverInput
  checkCancelled: () => void
}): Promise<LlmCallExecutionResult<AIMessage>> => {
  if (input.driver?.chatTools) {
    const result = await input.driver.chatTools(input.request)
    const finishReason = validateToolResponse({
      explicit: result.finishReason,
      responseMetadata: result.responseMetadata,
      message: result.message
    })
    return {
      output: result.message,
      rawText: result.rawText,
      streamed: result.streamed,
      usage: result.usage,
      responseMetadata: result.responseMetadata,
      usageMetadata: result.usageMetadata,
      finishReason
    }
  }

  if (input.request.streamingMode === 'force_stream') {
    return await streamToolCallingCore({
      request: input.request,
      checkCancelled: input.checkCancelled
    })
  }

  const request = input.request
  const providerKind = resolveConfigProviderKind(request.cfg)
  const runnable = createChatModel(request.cfg, {
    temperature: request.temperature ?? 0.2,
    streaming: false
  }) as ToolCallingModel
  const bound = runnable.bindTools(request.tools)
  const response = await bound.invoke(request.messages, createRunnableConfig(request.signal))
  const text = extractTextContent(response.content)
  const metadata = toInvocationMetadata({
    message: response,
    providerKind
  })
  const finishReason = validateToolResponse({
    responseMetadata: metadata.responseMetadata,
    message: response
  })
  return {
    output: response,
    rawText: text,
    streamed: false,
    finishReason,
    ...metadata
  }
}

export const createAiLlmExecutor = (input: {
  eventCtx: AiEventDispatchContext
  defaultStreamingMode?: AiLlmStreamingMode
  getConfig: () => Promise<LlmRuntimeConfig>
  saveConfig: (cfg: LlmRuntimeConfig) => Promise<void>
  checkCancelled: () => void
  abortSignal?: AbortSignal
  driver?: AiLlmDriver
}): AiLlmExecutor => {
  const defaultStreamingMode = resolveStreamingMode(input.defaultStreamingMode)
  const pendingTextRetries: PendingLlmRetries = new Map()

  return {
    chatStructured: async <T extends Record<string, unknown>>(
      request: AiLlmStructuredRequest<T>
    ): Promise<{
      output: T
      usage?: AiLlmUsage
    }> => {
      input.checkCancelled()
      // Review can fall back to a human. Avoid the main model's long network retry ladder.
      const reviewingTerminal = request.caller === 'human.terminal_review'
      const streamingMode = request.streamingMode || defaultStreamingMode
      const cfg = forManagedInvocation(await input.getConfig())
      const result = await runLlmCallWithActivity<T>({
        ctx: input.eventCtx,
        runId: input.eventCtx.runId,
        taskId: request.taskId,
        system: request.system,
        user: request.user,
        telemetry: {
          actionType: 'llm_structured_output',
          caller: request.caller,
          schemaName: request.schemaName,
          modelName: cfg.model_name,
          baseUrl: cfg.base_url,
          providerKind: resolveConfigProviderKind(cfg),
          streamingMode,
          attempt: 1,
          contextBudgetSnapshot: request.contextBudgetSnapshot
        },
        maxAttempts: reviewingTerminal ? 0 : AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
        classifyRetry: isManagedModelConfigId(cfg.id) ? classifyManagedLlmRetry : classifyLlmRetry,
        execute: async (observer) =>
          await withAbortTimeout({
            timeoutMs: reviewingTerminal ? 30_000 : AI_LLM_CALL_IDLE_TIMEOUT_MS,
            externalSignal: input.abortSignal,
            execute: async (signal, touch) => {
              const invocation = await invokeStructuredChatCore({
                driver: input.driver,
                request: {
                  caller: request.caller,
                  cfg,
                  schema: request.schema,
                  schemaName: request.schemaName,
                  system: request.system,
                  user: request.user,
                  temperature: request.temperature,
                  streamingMode,
                  observer,
                  checkCancelled: input.checkCancelled,
                  signal,
                  onActivity: touch,
                  retryOutputErrors: request.retryOutputErrors
                }
              })
              try {
                return {
                  ...invocation,
                  output: request.schema.parse(invocation.output)
                }
              } catch (error) {
                throw toLlmOutputError(error, invocation.rawText || '', request.retryOutputErrors)
              }
            }
          })
      })

      return {
        output: result.output,
        usage: result.usage
      }
    },

    chatText: async (request: AiLlmTextRequest): Promise<string> => {
      input.checkCancelled()
      const runSignal = input.abortSignal ?? input.eventCtx.abortSignal
      const abortSignal = runSignal && request.signal
        ? AbortSignal.any([runSignal, request.signal])
        : runSignal ?? request.signal
      if (abortSignal?.aborted) throw createCancelledError()
      const streamingMode = request.streamingMode || defaultStreamingMode
      const cfg = forManagedInvocation(await input.getConfig())
      const result = await runLlmCallWithActivity<string>({
        ctx: { ...input.eventCtx, abortSignal },
        pendingRetries: pendingTextRetries,
        runId: input.eventCtx.runId,
        taskId: request.taskId,
        system: request.system,
        user: request.user,
        telemetry: {
          actionType: 'llm_text_output',
          caller: request.caller,
          schemaName: request.schemaName,
          modelName: cfg.model_name,
          baseUrl: cfg.base_url,
          providerKind: resolveConfigProviderKind(cfg),
          streamingMode,
          attempt: 1
        },
        onTextDelta: request.onTextDelta,
        maxAttempts: AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
        classifyRetry: isManagedModelConfigId(cfg.id) ? classifyManagedLlmRetry : classifyLlmRetry,
        execute: async (observer) =>
          await withAbortTimeout({
            timeoutMs: AI_LLM_CALL_IDLE_TIMEOUT_MS,
            externalSignal: abortSignal,
            execute: async (signal, touch) =>
              await invokeTextChat({
                driver: input.driver,
                request: {
                  caller: request.caller,
                  cfg,
                  schemaName: request.schemaName,
                  system: request.system,
                  user: request.user,
                  temperature: request.temperature,
                  streamingMode,
                  observer,
                  checkCancelled: input.checkCancelled,
                  signal,
                  onActivity: touch
                }
              })
          })
      })

      return String(result.output || '')
    },

    chatMessages: async (request: AiLlmTextMessagesRequest): Promise<string> => {
      input.checkCancelled()
      const streamingMode = request.streamingMode || defaultStreamingMode
      const cfg = forManagedInvocation(await input.getConfig())
      const userHash = JSON.stringify(
        request.messages.map((message) => ({
          role: message.getType(),
          content: serializeMessageContentForTelemetry(message.content)
        }))
      )
      const result = await runLlmCallWithActivity<string>({
        ctx: input.eventCtx,
        runId: input.eventCtx.runId,
        taskId: request.taskId,
        system: '',
        user: userHash,
        telemetry: {
          actionType: 'llm_text_output',
          caller: request.caller,
          schemaName: request.schemaName,
          modelName: cfg.model_name,
          baseUrl: cfg.base_url,
          providerKind: resolveConfigProviderKind(cfg),
          streamingMode,
          attempt: 1
        },
        onTextDelta: request.onTextDelta,
        maxAttempts: AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
        classifyRetry: isManagedModelConfigId(cfg.id) ? classifyManagedLlmRetry : classifyLlmRetry,
        execute: async (observer) =>
          await withAbortTimeout({
            timeoutMs: AI_LLM_CALL_IDLE_TIMEOUT_MS,
            externalSignal: input.abortSignal,
            execute: async (signal, touch) =>
              await invokeTextMessagesChat({
                driver: input.driver,
                request: {
                  onActivity: touch,
                  caller: request.caller,
                  cfg,
                  schemaName: request.schemaName,
                  messages: request.messages,
                  tools: request.tools,
                  temperature: request.temperature,
                  streamingMode,
                  observer,
                  checkCancelled: input.checkCancelled,
                  signal
                }
              })
          })
      })

      return String(result.output || '')
    },

    chatTools: async (request: AiLlmToolCallRequest): Promise<AiLlmToolCallResult> => {
      input.checkCancelled()
      const cfg = forManagedInvocation(await input.getConfig())
      const providerKind = resolveConfigProviderKind(cfg)
      const streamingMode = request.streamingMode || defaultStreamingMode
      const systemHash = JSON.stringify(
        request.tools.map((tool) => ({
          name: String(tool.name || '').trim(),
          description: String(tool.description || '').trim()
        }))
      )
      const userHash = JSON.stringify(
        request.messages.map((message) => ({
          role: message.getType(),
          content: serializeMessageContentForTelemetry(message.content)
        }))
      )
      const requestWire = input.eventCtx.recordLlmIo
        ? serializeChatToolsRequestWire({ messages: request.messages, tools: request.tools })
        : undefined
      const result = await runLlmCallWithActivity<AIMessage>({
        ctx: input.eventCtx,
        runId: input.eventCtx.runId,
        taskId: request.taskId,
        system: systemHash,
        user: userHash,
        requestWire,
        telemetry: {
          actionType: 'llm_tool_calls',
          caller: request.caller,
          schemaName: 'human_brain_tool_calls',
          modelName: cfg.model_name,
          baseUrl: cfg.base_url,
          providerKind,
          streamingMode,
          attempt: 1,
          contextBudgetSnapshot: request.contextBudgetSnapshot
        },
        onTextDelta: request.onTextDelta,
        onTextReset: request.onTextReset,
        onToolCallDelta: request.onToolCallDelta,
        maxAttempts: AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
        classifyRetry: isManagedModelConfigId(cfg.id) ? classifyManagedLlmRetry : classifyLlmRetry,
        execute: async (observer) =>
          await withAbortTimeout({
            timeoutMs: AI_LLM_CALL_IDLE_TIMEOUT_MS,
            externalSignal: input.abortSignal,
            execute: async (signal, touch) =>
              await invokeToolCallingCore({
                driver: input.driver,
                checkCancelled: input.checkCancelled,
                request: {
                  onActivity: touch,
                  caller: request.caller,
                  cfg,
                  schemaName: 'human_brain_tool_calls',
                  messages: request.messages,
                  tools: request.tools,
                  temperature: request.temperature,
                  streamingMode,
                  observer,
                  signal
                }
              })
          })
      })

      return {
        message: result.output,
        usage: result.usage,
        finishReason: (result.finishReason as AiLlmFinishReason) || 'unknown'
      }
    }
  }
}

export const invokeStructuredChat = async <T extends Record<string, unknown>>(input: {
  caller: string
  cfg: LlmRuntimeConfig
  schema: z.ZodType<T>
  schemaName: string
  system: string
  user: string
  temperature?: number
  streamingMode?: AiLlmStreamingMode
}): Promise<{
  output: T
  rawText?: string
  streamed?: boolean
  usage?: AiLlmUsage
}> => {
  const result = await withAbortTimeout({
    timeoutMs: AI_LLM_CALL_IDLE_TIMEOUT_MS,
    execute: async (signal, touch) =>
      await invokeStructuredChatCore({
        request: {
          caller: input.caller,
          cfg: input.cfg,
          schema: input.schema,
          schemaName: input.schemaName,
          system: input.system,
          user: input.user,
          temperature: input.temperature,
          streamingMode:
            input.streamingMode === 'force_stream' ? 'force_stream' : 'force_non_stream',
          checkCancelled: () => undefined,
          signal,
          onActivity: touch
        }
      })
  })

  let output: T
  try {
    output = input.schema.parse(result.output)
  } catch (error) {
    throw toLlmOutputError(error, result.rawText)
  }

  return {
    output,
    rawText: result.rawText,
    streamed: result.streamed,
    usage: result.usage
  }
}
