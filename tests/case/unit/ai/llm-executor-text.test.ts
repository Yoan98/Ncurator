import { beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod/v4'
import { AIMessage, HumanMessage } from '@langchain/core/messages'
import * as wire from '../../../../src/main/services/ai/utils/llmRequestWire'

const { createChatModelMock } = vi.hoisted(() => ({
  createChatModelMock: vi.fn()
}))

vi.mock('../../../../src/main/services/llm/chatModel', () => ({
  createChatModel: createChatModelMock
}))

import { AI_LLM_CALL_RETRY_INTERVAL_MS } from '../../../../src/main/services/ai/constants'
import { createAiLlmExecutor } from '../../../../src/main/services/ai/llmExecutor'
import type { AiLlmDriver } from '../../../../src/main/services/ai/llmExecutor'
import { LlmProviderError } from '../../../../src/main/services/ai/errors'
import type { AiLlmIoRecord, AiRunEvent, LlmRuntimeConfig } from '../../../../src/shared/types'

const baseConfig: LlmRuntimeConfig = {
  id: 'cfg-1',
  name: 'Unit Config',
  providerKind: 'openai-compatible',
  base_url: 'https://example.test/v1',
  model_name: 'gpt-5',
  api_key: 'test-key'
}

describe('ai unit llm executor text path', () => {
  beforeEach(() => {
    createChatModelMock.mockReset()
  })

  it('serializes the diagnostic tool request only for an active observer', async () => {
    const serialize = vi.spyOn(wire, 'serializeChatToolsRequestWire')
    const records: AiLlmIoRecord[] = []
    const messages = [new HumanMessage('hello')]
    const chatTools = vi.fn<NonNullable<AiLlmDriver['chatTools']>>(async () => ({
      message: new AIMessage('done')
    }))
    try {
      for (const observed of [false, true]) {
        const executor = createAiLlmExecutor({
          eventCtx: {
            runId: 'test',
            sendEvent: () => undefined,
            recordLlmIo: observed ? (record) => records.push(record) : undefined
          },
          defaultStreamingMode: 'force_non_stream',
          getConfig: async () => baseConfig,
          saveConfig: async () => undefined,
          checkCancelled: () => undefined,
          driver: { chatTools }
        })
        await executor.chatTools({ caller: 'human.brain', messages, tools: [] })
        expect(serialize).toHaveBeenCalledTimes(observed ? 1 : 0)
        expect(chatTools.mock.lastCall?.[0].messages).toEqual(messages)
      }
      expect(records[0]?.requestWire).toEqual(serialize.mock.results[0]?.value)
    } finally {
      serialize.mockRestore()
    }
  })

  it('aborts a stalled terminal review in 30 seconds without main-model retries', async () => {
    vi.useFakeTimers()
    try {
      const chatStructured = vi.fn<NonNullable<AiLlmDriver['chatStructured']>>(
        () => new Promise(() => {})
      )
      const executor = createAiLlmExecutor({
        eventCtx: { runId: 'review', sendEvent: () => undefined, recordLlmIo: () => undefined },
        getConfig: async () => baseConfig,
        saveConfig: async () => undefined,
        checkCancelled: () => undefined,
        driver: { chatStructured },
        defaultStreamingMode: 'force_non_stream'
      })
      const pending = executor.chatStructured({
        caller: 'human.terminal_review',
        schemaName: 'terminal_review',
        schema: z.object({}),
        system: 'system',
        user: 'user',
        retryOutputErrors: false
      })
      const result = expect(pending).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(30_001)
      await result
      expect(chatStructured).toHaveBeenCalledOnce()
      expect(chatStructured.mock.calls[0][0].signal?.aborted).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('invokes the model once and returns the text output', async () => {
    const events: AiRunEvent[] = []
    const llmIoRecords: AiLlmIoRecord[] = []

    createChatModelMock.mockImplementation(() => ({
      invoke: async () => ({
        content: 'Hello from the model'
      }),
      stream: async () => ({
        async *[Symbol.asyncIterator]() {
          yield {
            content: 'unexpected'
          }
        }
      }),
      withConfig: () => {
        throw new Error('text output should not call withConfig')
      }
    }))

    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-1',
        sendEvent: (event) => events.push(event),
        recordLlmIo: (record) => llmIoRecords.push(record)
      },
      defaultStreamingMode: 'force_non_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined
    })

    const result = await executor.chatText({
      caller: 'human.mouth',
      taskId: 'task-1',
      schemaName: 'human_mouth_markdown',
      system: 'system prompt',
      user: 'user prompt'
    })

    expect(result).toBe('Hello from the model')
    expect(createChatModelMock).toHaveBeenCalledTimes(1)
    expect(
      events.some(
        (event) =>
          event.type === 'activity' &&
          event.actionType === 'llm_text_output' &&
          event.status === 'completed'
      )
    ).toBe(true)
    expect(llmIoRecords[0]).toMatchObject({
      caller: 'human.mouth',
      streamingMode: 'force_non_stream',
      streamed: false,
      rawText: 'Hello from the model',
      status: 'completed'
    })
  })

  it('forwards image blocks to the main model and preserves an unsupported-image error', async () => {
    const invoke = vi.fn(async (messages: HumanMessage[]) => {
      expect(JSON.stringify(messages[0]?.content)).toContain('data:image/png;base64,AA==')
      throw new LlmProviderError({
        message: 'image input is not supported by this model',
        httpStatus: 400,
        providerCode: 'unsupported_image',
        retryable: false
      })
    })
    createChatModelMock.mockImplementation(() => ({ invoke }))
    const executor = createAiLlmExecutor({
      eventCtx: { runId: 'run-image-unsupported', sendEvent: () => undefined },
      defaultStreamingMode: 'force_non_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined
    })

    await expect(
      executor.chatMessages({
        caller: 'human.brain',
        taskId: 'task-image-unsupported',
        schemaName: 'human_brain_messages',
        messages: [
          new HumanMessage({
            content: [
              { type: 'text', text: '读取图片' },
              { type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }
            ]
          })
        ]
      })
    ).rejects.toMatchObject({
      message: 'image input is not supported by this model',
      httpStatus: 400,
      providerCode: 'unsupported_image'
    })
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('includes image identity in context hashes without recording base64 payloads', async () => {
    const llmIoRecords: AiLlmIoRecord[] = []
    createChatModelMock.mockImplementation(() => ({
      invoke: async () => ({ content: 'ok' })
    }))
    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-image-hash',
        sendEvent: () => undefined,
        recordLlmIo: (record) => llmIoRecords.push(record)
      },
      defaultStreamingMode: 'force_non_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined
    })
    for (const payload of ['AA==', 'AQ==']) {
      await executor.chatMessages({
        caller: 'human.brain',
        schemaName: 'human_brain_messages',
        messages: [
          new HumanMessage({
            content: [
              { type: 'text', text: '读取图片' },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${payload}` } }
            ]
          })
        ]
      })
    }

    expect(llmIoRecords).toHaveLength(2)
    expect(llmIoRecords[0]?.dynamicContextHash).not.toBe(llmIoRecords[1]?.dynamicContextHash)
    expect(JSON.stringify(llmIoRecords)).not.toContain('data:image/png;base64,AA==')
    expect(JSON.stringify(llmIoRecords)).not.toContain('data:image/png;base64,AQ==')
  })

  it('forwards driver structured output and text output without persisting preferences', async () => {
    const saveConfig = vi.fn(async () => undefined)
    const driver: AiLlmDriver = {
      chatStructured: async () => ({
        output: { answer: 'from driver' },
        rawText: '{"answer":"from driver"}'
      }),
      chatText: async () => ({
        output: 'text from driver',
        rawText: 'text from driver'
      })
    }

    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-driver',
        sendEvent: () => undefined
      },
      defaultStreamingMode: 'force_non_stream',
      getConfig: async () => baseConfig,
      saveConfig,
      checkCancelled: () => undefined,
      driver
    })

    const structuredResult = await executor.chatStructured({
      caller: 'human.brain',
      schemaName: 'unit_schema',
      schema: z.object({ answer: z.string() }),
      system: 'Return JSON only.',
      user: 'Say hello.'
    })
    const textResult = await executor.chatText({
      caller: 'human.mouth',
      schemaName: 'unit_schema',
      system: 'system',
      user: 'user'
    })

    expect(structuredResult.output).toEqual({ answer: 'from driver' })
    expect(textResult).toBe('text from driver')
    expect(saveConfig).not.toHaveBeenCalled()
  })

  it('recovers when ResourceExhausted fails twice and the third attempt succeeds', async () => {
    vi.useFakeTimers()
    try {
      const events: AiRunEvent[] = []
      let callCount = 0
      const driver: AiLlmDriver = {
        chatStructured: async () => {
          callCount += 1
          if (callCount < 3) {
            throw new LlmProviderError({
              message: '503 ResourceExhausted: Worker local total request limit reached (48/48)',
              httpStatus: 503,
              providerCode: 'resource_exhausted',
              retryable: true
            })
          }
          return {
            output: { answer: 'recovered on attempt 3' },
            rawText: '{"answer":"recovered on attempt 3"}'
          }
        }
      }

      const executor = createAiLlmExecutor({
        eventCtx: {
          runId: 'run-resource-exhausted-recovery',
          sendEvent: (event) => events.push(event)
        },
        defaultStreamingMode: 'force_non_stream',
        getConfig: async () => baseConfig,
        saveConfig: async () => undefined,
        checkCancelled: () => undefined,
        driver
      })

      const resultPromise = executor.chatStructured({
        caller: 'human.brain',
        schemaName: 'unit_schema',
        schema: z.object({ answer: z.string() }),
        system: 'Return JSON only.',
        user: 'List files.'
      })

      await vi.advanceTimersByTimeAsync(2 * AI_LLM_CALL_RETRY_INTERVAL_MS)
      const result = await resultPromise

      const retryStarted = events.filter(
        (event) =>
          event.type === 'assistant_process_group_started' && event.display.kind === 'retry'
      )
      expect(result.output).toEqual({ answer: 'recovered on attempt 3' })
      expect(callCount).toBe(3)
      expect(retryStarted.map((event) => event.display)).toEqual([
        expect.objectContaining({ kind: 'retry', attempt: 1, maxAttempts: 5 }),
        expect.objectContaining({ kind: 'retry', attempt: 2, maxAttempts: 5 })
      ])
      expect(events.some((event) => event.type === 'assistant_process_group_completed')).toBe(true)
      expect(events.some((event) => event.type === 'assistant_process_group_failed')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries schema-invalid structured output when retryOutputErrors is set', async () => {
    vi.useFakeTimers()
    try {
      let callCount = 0
      const driver: AiLlmDriver = {
        chatStructured: async () => {
          callCount += 1
          if (callCount < 3) {
            return {
              output: { wrong: true },
              rawText: '{"wrong":true}'
            }
          }
          return {
            output: { ok: true },
            rawText: '{"ok":true}'
          }
        }
      }

      const executor = createAiLlmExecutor({
        eventCtx: {
          runId: 'run-output-retry',
          sendEvent: () => undefined
        },
        defaultStreamingMode: 'force_non_stream',
        getConfig: async () => baseConfig,
        saveConfig: async () => undefined,
        checkCancelled: () => undefined,
        driver
      })

      const resultPromise = executor.chatStructured({
        caller: 'human.brain',
        schemaName: 'human_brain',
        schema: z.object({ ok: z.boolean() }),
        system: 'Return JSON only.',
        user: 'Decide.',
        retryOutputErrors: true
      })

      await vi.advanceTimersByTimeAsync(2 * AI_LLM_CALL_RETRY_INTERVAL_MS)
      const result = await resultPromise
      expect(result.output).toEqual({ ok: true })
      expect(callCount).toBe(3)
    } finally {
      vi.useRealTimers()
    }
  })

  it('forwards streamed text deltas through the observer and records stream metadata', async () => {
    const events: AiRunEvent[] = []
    const llmIoRecords: AiLlmIoRecord[] = []
    const answerChunks: string[] = []

    const driver: AiLlmDriver = {
      chatText: async (input) => {
        input.observer?.onDelta?.('Hello')
        input.observer?.onDelta?.(' world')
        return {
          output: 'Hello world',
          rawText: 'Hello world',
          streamed: true
        }
      }
    }

    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-2',
        sendEvent: (event) => events.push(event),
        recordLlmIo: (record) => llmIoRecords.push(record)
      },
      defaultStreamingMode: 'force_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined,
      driver
    })

    const result = await executor.chatText({
      caller: 'human.mouth',
      taskId: 'task-2',
      schemaName: 'human_mouth_markdown',
      system: 'system prompt',
      user: 'user prompt',
      onTextDelta: (text) => answerChunks.push(text)
    })

    expect(result).toBe('Hello world')
    expect(answerChunks).toEqual(['Hello', ' world'])

    const streamEvents = events.filter((event) => event.type === 'llm_stream_delta')
    expect(streamEvents).toHaveLength(2)
    expect(streamEvents[0]).toMatchObject({
      type: 'llm_stream_delta',
      runId: 'run-2',
      taskId: 'task-2',
      caller: 'human.mouth',
      chunkIndex: 1,
      text: 'Hello',
      internal: true
    })
    expect(llmIoRecords[0]).toMatchObject({
      caller: 'human.mouth',
      streamingMode: 'force_stream',
      streamed: true,
      chunkCount: 2,
      rawText: 'Hello world',
      status: 'completed'
    })
  })

  it('fails early when a streamed response stalls on blank deltas', async () => {
    const events: AiRunEvent[] = []
    const llmIoRecords: AiLlmIoRecord[] = []

    createChatModelMock.mockImplementation(() => ({
      invoke: async () => ({
        content: 'unexpected'
      }),
      stream: async () => ({
        async *[Symbol.asyncIterator]() {
          yield {
            content: '{"partial":'
          }
          for (let index = 0; index < 513; index += 1) {
            yield {
              content: ' \t   '
            }
          }
        }
      }),
      withConfig: () => {
        throw new Error('text output should not call withConfig')
      }
    }))

    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-3',
        sendEvent: (event) => events.push(event),
        recordLlmIo: (record) => llmIoRecords.push(record)
      },
      defaultStreamingMode: 'force_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined
    })

    await expect(
      executor.chatText({
        caller: 'human.brain',
        taskId: 'task-3',
        schemaName: 'human_brain_decision',
        system: 'system prompt',
        user: 'user prompt'
      })
    ).rejects.toThrow('llm_stream_blank_delta_stall; blankChunks=513')

    const failedActivity = events
      .filter((event) => event.type === 'activity')
      .find((event) => event.type === 'activity' && event.status === 'failed')
    expect(failedActivity).toMatchObject({
      type: 'activity',
      actionType: 'llm_text_output',
      status: 'failed',
      details: {
        streamed: true,
        chunkCount: 513,
        reason: 'unexpected_error'
      }
    })
    expect(llmIoRecords[0]).toMatchObject({
      caller: 'human.brain',
      schemaName: 'human_brain_decision',
      streamingMode: 'force_stream',
      streamed: true,
      chunkCount: 513,
      status: 'failed',
      reason: expect.stringContaining('llm_stream_blank_delta_stall; blankChunks=513')
    })
  })

  it('preserves cancellation errors when external abort is triggered', async () => {
    const controller = new AbortController()
    const driver: AiLlmDriver = {
      chatText: async (input) =>
        await new Promise((_resolve, reject) => {
          input.signal?.addEventListener(
            'abort',
            () => reject(Object.assign(new Error('cancelled'), { code: 'CANCELLED' })),
            { once: true }
          )
        })
    }
    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-cancel',
        sendEvent: () => undefined
      },
      defaultStreamingMode: 'force_non_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined,
      abortSignal: controller.signal,
      driver
    })

    const pending = executor.chatText({
      caller: 'human.mouth',
      taskId: 'task-cancel',
      schemaName: 'human_mouth_markdown',
      system: 'system prompt',
      user: 'user prompt'
    })
    setTimeout(() => controller.abort(), 0)

    await expect(pending).rejects.toMatchObject({
      message: '已取消',
      code: 'CANCELLED'
    })
  })

  const textRequests = (chatText: NonNullable<AiLlmDriver['chatText']>) => {
    const run = new AbortController()
    const events: AiRunEvent[] = []
    const executor = createAiLlmExecutor({
      eventCtx: { runId: 'run-summary', sendEvent: (event) => events.push(event) },
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined,
      abortSignal: run.signal,
      driver: { chatText }
    })
    const request = (user: string, signal?: AbortSignal) =>
      executor.chatText({
        caller: 'human.context_compaction',
        schemaName: 'human_history_compaction',
        system: 'system',
        user,
        signal
      })
    return { request, run, events }
  }

  it.each(['group', 'run'])('forwards %s cancellation to both active text requests', async (source) => {
    const group = new AbortController()
    const signals: AbortSignal[] = []
    const ready = Promise.withResolvers<void>()
    const { run, request } = textRequests(async ({ signal }) => {
      signals.push(signal!)
      if (signals.length === 2) ready.resolve()
      return new Promise<never>((_, reject) => {
        signal!.addEventListener('abort', () => reject(signal!.reason), { once: true })
      })
    })
    const pending = Promise.allSettled([request('history', group.signal), request('prefix', group.signal)])
    await ready.promise
    if (source === 'group') group.abort()
    else run.abort()
    expect(await pending).toMatchObject([
      { status: 'rejected', reason: { code: 'CANCELLED' } },
      { status: 'rejected', reason: { code: 'CANCELLED' } }
    ])
    expect(signals.every((signal) => signal.aborted)).toBe(true)
    expect(run.signal.aborted).toBe(source === 'run')
    expect(group.signal.aborted).toBe(source === 'group')
  })

  it('cancels a pending retry without resending it or cancelling later requests', async () => {
    vi.useFakeTimers()
    try {
      const group = new AbortController()
      const calls: string[] = []
      const { request, events } = textRequests(async ({ user }) => {
        calls.push(user)
        if (user === 'history') throw Object.assign(new Error('busy'), { status: 429 })
        return { output: 'done' }
      })
      const pending = request('history', group.signal)
      const result = expect(pending).rejects.toMatchObject({ code: 'CANCELLED' })
      await vi.advanceTimersByTimeAsync(0)
      expect(events).toContainEqual(expect.objectContaining({ type: 'assistant_process_group_started' }))
      group.abort()
      await result
      await vi.advanceTimersByTimeAsync(2 * AI_LLM_CALL_RETRY_INTERVAL_MS)
      await expect(request('new')).resolves.toBe('done')
      expect(calls).toEqual(['history', 'new'])
      expect(events.filter((event) => event.type === 'assistant_process_group_completed')).toHaveLength(1)
      expect(events.some((event) => event.type === 'assistant_process_group_failed')).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps the shared retry row until the last parallel summary recovers', async () => {
    vi.useFakeTimers()
    try {
      const calls: string[] = []
      const history = Promise.withResolvers<{ output: string }>()
      const { request, events } = textRequests(async ({ user }) => {
        const first = !calls.includes(user)
        calls.push(user)
        if (first) throw Object.assign(new Error(user), { status: 429 })
        return user === 'history' ? history.promise : { output: 'prefix ok' }
      })
      const first = request('history')
      const second = request('prefix')
      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toEqual(['history', 'prefix'])
      expect(events.filter((event) => event.type === 'assistant_process_group_started')).toHaveLength(2)
      await vi.advanceTimersByTimeAsync(AI_LLM_CALL_RETRY_INTERVAL_MS)
      expect(calls).toEqual(['history', 'prefix', 'history', 'prefix'])
      await expect(second).resolves.toBe('prefix ok')
      const starts = events.filter((event) => event.type === 'assistant_process_group_started')
      expect(starts.at(-1)).toMatchObject({ display: { kind: 'retry', message: 'history' } })
      expect(events.some((event) => event.type === 'assistant_process_group_completed')).toBe(false)
      history.resolve({ output: 'history ok' })
      await expect(first).resolves.toBe('history ok')
      expect(events.filter((event) => event.type === 'assistant_process_group_completed')).toHaveLength(1)
      expect(calls).toEqual(['history', 'prefix', 'history', 'prefix'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('retries only the rejected summary without replaying its completed sibling', async () => {
    vi.useFakeTimers()
    try {
      const calls: string[] = []
      const { request } = textRequests(async ({ user }) => {
        const first = !calls.includes(user)
        calls.push(user)
        if (user === 'prefix' && first) throw Object.assign(new Error('busy'), { status: 429 })
        return { output: user }
      })
      const results = Promise.all([request('history'), request('prefix')])
      await vi.advanceTimersByTimeAsync(AI_LLM_CALL_RETRY_INTERVAL_MS)
      expect(calls).toEqual(['history', 'prefix', 'prefix'])
      await expect(results).resolves.toEqual(['history', 'prefix'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('preserves the failed retry row when the sibling is cancelled', async () => {
    vi.useFakeTimers()
    try {
      const group = new AbortController()
      let attempts = 0
      const { request, events } = textRequests(async ({ user }) => {
        if (user === 'history' && ++attempts > 1) {
          throw Object.assign(new Error('fatal'), { status: 400 })
        }
        throw Object.assign(new Error(user), { status: 429 })
      })
      const calls = [request('history', group.signal), request('prefix', group.signal)]
      const failed = Promise.all(calls).catch((error) => {
        group.abort()
        throw error
      })
      const result = expect(failed).rejects.toThrow('fatal')
      await vi.advanceTimersByTimeAsync(AI_LLM_CALL_RETRY_INTERVAL_MS)
      await result
      await Promise.allSettled(calls)
      expect(events.filter((event) => event.type === 'assistant_process_group_failed')).toHaveLength(1)
      expect(events.some((event) => event.type === 'assistant_process_group_completed')).toBe(false)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('cancels a hanging first-token stream within 500ms', async () => {
    const controller = new AbortController()
    createChatModelMock.mockImplementation(() => ({
      bindTools: () => ({
        stream: async () => ({
          async *[Symbol.asyncIterator]() {
            await new Promise(() => undefined)
            yield undefined
          }
        })
      }),
      stream: async () => ({
        async *[Symbol.asyncIterator]() {
          await new Promise(() => undefined)
          yield undefined
        }
      }),
      invoke: async () => {
        await new Promise(() => undefined)
        return { content: 'unreachable' }
      }
    }))

    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-hanging-stream',
        sendEvent: () => undefined
      },
      defaultStreamingMode: 'force_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined,
      abortSignal: controller.signal
    })

    const pending = executor.chatTools({
      caller: 'human.brain',
      taskId: 'task-hanging-stream',
      messages: [new HumanMessage('你好')],
      tools: []
    })
    setTimeout(() => controller.abort(), 20)
    const startedAt = Date.now()

    await expect(pending).rejects.toMatchObject({
      message: '已取消',
      code: 'CANCELLED'
    })
    expect(Date.now() - startedAt).toBeLessThan(500)
  })

  it('treats a stream that silently ends on abort as cancellation', async () => {
    const controller = new AbortController()
    createChatModelMock.mockImplementation(() => ({
      stream: async (_messages: unknown, config?: { signal?: AbortSignal }) => ({
        async *[Symbol.asyncIterator]() {
          const signal = config?.signal
          await new Promise<void>((resolve) => {
            if (!signal) return
            if (signal.aborted) {
              resolve()
              return
            }
            signal.addEventListener('abort', () => resolve(), { once: true })
          })
          yield undefined
        }
      }),
      invoke: async () => ({ content: 'unreachable' })
    }))

    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-silent-abort',
        sendEvent: () => undefined
      },
      defaultStreamingMode: 'force_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined,
      abortSignal: controller.signal
    })

    const pending = executor.chatText({
      caller: 'human.mouth',
      taskId: 'task-silent-abort',
      schemaName: 'human_mouth_markdown',
      system: 'system prompt',
      user: '你好'
    })
    setTimeout(() => controller.abort(), 20)
    const startedAt = Date.now()

    await expect(pending).rejects.toMatchObject({
      message: '已取消',
      code: 'CANCELLED'
    })
    expect(Date.now() - startedAt).toBeLessThan(500)
  })

  it('does not pass a whole-request timeout into model creation', async () => {
    createChatModelMock.mockImplementation(() => ({
      invoke: async () => ({
        content: 'ok'
      }),
      stream: async () => ({
        async *[Symbol.asyncIterator]() {
          yield { content: 'ok' }
        }
      }),
      withConfig: () => {
        throw new Error('text output should not call withConfig')
      }
    }))

    const executor = createAiLlmExecutor({
      eventCtx: {
        runId: 'run-timeout-prop',
        sendEvent: () => undefined
      },
      defaultStreamingMode: 'force_non_stream',
      getConfig: async () => baseConfig,
      saveConfig: async () => undefined,
      checkCancelled: () => undefined
    })

    await executor.chatText({
      caller: 'human.mouth',
      taskId: 'task-timeout-prop',
      schemaName: 'human_mouth_markdown',
      system: 'system prompt',
      user: 'user prompt'
    })

    expect(createChatModelMock.mock.calls[0]?.[1]).not.toHaveProperty('timeout')
  })
})
