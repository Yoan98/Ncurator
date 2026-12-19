import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  runLlmCallWithActivity,
  runStructuredChatWithActivity
} from '../../../../src/main/services/ai/utils/structuredChatActivity'
import {
  classifyLlmRetry,
  classifyManagedLlmRetry,
  ManagedAdmissionRejection
} from '../../../../src/main/services/ai/llmRetry'
import {
  AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
  AI_LLM_CALL_RETRY_INTERVAL_MS
} from '../../../../src/main/services/ai/constants'
import { LlmProviderError } from '../../../../src/main/services/ai/errors'
import type { AiLlmIoRecord, AiRunEvent } from '../../../../src/shared/types'

const managedTelemetry = {
  actionType: 'llm_text_output',
  caller: 'human.brain',
  schemaName: 'brain',
  modelName: 'managed-fixture',
  baseUrl: 'https://example.test/v2',
  streamingMode: 'force_stream'
} as const

const RETRY_INTERVAL_MS = 5_000
const useRetryClock = (): void => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
}

describe('ai unit structured chat activity', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('resets streamed draft before a retry so stale chunks are not duplicated', async () => {
    useRetryClock()
    let attempt = 0
    let visible = ''
    const requests: boolean[] = []
    const pending = runLlmCallWithActivity({
      ctx: {
        runId: 'retry-run',
        sendEvent: (event) => {
          if (event.type === 'llm_request_state') requests.push(event.requesting)
        }
      },
      runId: 'retry-run',
      system: 'system',
      user: 'user',
      telemetry: {
        actionType: 'llm_tool_calls',
        caller: 'human.brain',
        schemaName: 'brain',
        modelName: 'model',
        baseUrl: 'https://example.test/v1',
        streamingMode: 'force_stream'
      },
      maxAttempts: 2,
      classifyRetry: () => ({ retryable: true, message: 'retry' }),
      onTextDelta: (text) => {
        visible += text
      },
      onTextReset: () => {
        visible = ''
      },
      execute: async (observer) => {
        attempt += 1
        if (attempt === 1) {
          observer.onDelta?.('stale')
          throw new Error('network')
        }
        observer.onDelta?.('fresh')
        return { output: 'fresh', rawText: 'fresh', streamed: true }
      }
    })
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS)
    const result = await pending

    expect(result.output).toBe('fresh')
    expect(visible).toBe('fresh')
    expect(requests).toEqual([true, false, true, false])
  })

  it('hides the retry row as soon as the retried call produces output', async () => {
    useRetryClock()
    const events: string[] = []
    let attempt = 0
    const pending = runLlmCallWithActivity({
      ctx: {
        runId: 'retry-early-run',
        sendEvent: (event) => {
          if (event.type === 'assistant_process_group_started') events.push('retry-started')
          if (event.type === 'assistant_process_group_completed') events.push('retry-completed')
        }
      },
      runId: 'retry-early-run',
      system: 'system',
      user: 'user',
      telemetry: {
        actionType: 'llm_text_output',
        caller: 'human.brain',
        schemaName: 'brain',
        modelName: 'model',
        baseUrl: 'https://example.test/v1',
        streamingMode: 'force_stream'
      },
      maxAttempts: 2,
      classifyRetry: () => ({ retryable: true, message: 'retry' }),
      execute: async (observer) => {
        attempt += 1
        if (attempt === 1) throw new Error('network')
        observer.onDelta?.('fresh')
        events.push('call-resolved')
        return { output: 'fresh', rawText: 'fresh', streamed: true }
      }
    })
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS)
    await pending

    // 首个片段到达后就撤行，不等整次调用结束，否则正文在流、顶部还挂着“正在重试”。
    expect(events).toEqual(['retry-started', 'retry-completed', 'call-resolved'])
  })

  it('keeps a failed retry row when the retried call dies after producing output', async () => {
    useRetryClock()
    const events: string[] = []
    let attempt = 0
    const pending = runLlmCallWithActivity({
        ctx: {
          runId: 'retry-midstream-failure-run',
          sendEvent: (event) => {
            if (event.type === 'assistant_process_group_started') events.push('retry-started')
            if (event.type === 'assistant_process_group_completed') events.push('retry-completed')
            if (event.type === 'assistant_process_group_failed') events.push('retry-failed')
          }
        },
        runId: 'retry-midstream-failure-run',
        system: 'system',
        user: 'user',
        telemetry: {
          actionType: 'llm_text_output',
          caller: 'human.brain',
          schemaName: 'brain',
          modelName: 'model',
          baseUrl: 'https://example.test/v1',
          streamingMode: 'force_stream'
        },
        maxAttempts: 1,
        classifyRetry: () => ({ retryable: true, message: 'retry' }),
        execute: async (observer) => {
          attempt += 1
          if (attempt === 1) throw new Error('network')
          observer.onDelta?.('half')
          throw new Error('stream broke')
        }
      })
    const outcome = expect(pending).rejects.toBeTruthy()
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS)
    await outcome

    expect(events).toEqual(['retry-started', 'retry-completed', 'retry-started', 'retry-failed'])
  })

  it('aborts retry sleep when the run is cancelled', async () => {
    const controller = new AbortController()
    let attempt = 0
    const startedAt = Date.now()
    await expect(
      runLlmCallWithActivity({
        ctx: {
          runId: 'cancel-sleep-run',
          sendEvent: () => undefined,
          abortSignal: controller.signal
        },
        runId: 'cancel-sleep-run',
        system: 'system',
        user: 'user',
        telemetry: {
          actionType: 'llm_tool_calls',
          caller: 'human.brain',
          schemaName: 'brain',
          modelName: 'model',
          baseUrl: 'https://example.test/v1',
          streamingMode: 'force_stream'
        },
        maxAttempts: 3,
        classifyRetry: () => ({ retryable: true, message: 'retry' }),
        execute: async () => {
          attempt += 1
          if (attempt === 1) {
            setTimeout(() => controller.abort(), 20)
            throw new Error('timeout')
          }
          return { output: 'fresh', rawText: 'fresh', streamed: true }
        }
      })
    ).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(attempt).toBe(1)
    expect(Date.now() - startedAt).toBeLessThan(3_000)
  })

  it('does not attach a provider-specific wait to capacity classification', () => {
    const error = Object.assign(
      new Error('ResourceExhausted: Worker local total request limit reached (69/48)'),
      { status: 503, code: 'resource_exhausted' }
    )

    expect(classifyLlmRetry(error)).toEqual({ retryable: true, message: error.message })
    expect(AI_LLM_CALL_RETRY_INTERVAL_MS).toBe(RETRY_INTERVAL_MS)
  })

  it.each([
    ['model_concurrency_limited', '模型请求排队中'],
    ['settlement_in_progress', '请求处理中']
  ] as const)(
    'waits five seconds after a verified %s admission rejection and keeps the original call ID',
    async (code, message) => {
      useRetryClock()
      try {
        const callIds: string[] = []
        const started: AiRunEvent[] = []
        const rejection = new ManagedAdmissionRejection(code, message)
        const pending = runLlmCallWithActivity({
          ctx: {
            runId: 'managed-retry-run',
            sendEvent: (event) => {
              if (event.type === 'assistant_process_group_started') started.push(event)
            }
          },
          runId: 'managed-retry-run',
          system: 'system',
          user: 'user',
          telemetry: managedTelemetry,
          maxAttempts: AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
          classifyRetry: classifyManagedLlmRetry,
          execute: async (_observer, callId) => {
            callIds.push(callId)
            if (callIds.length === 1) throw rejection
            return { output: 'success' }
          }
        })
        await vi.advanceTimersByTimeAsync(0)
        expect(callIds).toHaveLength(1)
        expect(started).toHaveLength(1)
        expect(started[0]).toMatchObject({
          display: { kind: 'retry', attempt: 1, maxAttempts: 5, message }
        })
        await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS - 1)
        expect(callIds).toHaveLength(1)
        await vi.advanceTimersByTimeAsync(1)
        await expect(pending).resolves.toMatchObject({ output: 'success' })
        expect(callIds).toEqual([callIds[0], callIds[0]])
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it.each([
    new DOMException('response timed out', 'TimeoutError'),
    new LlmProviderError({
      message: 'upstream limit',
      httpStatus: 429,
      providerCode: 'rate_limit_exceeded'
    }),
    new LlmProviderError({
      message: 'permit response lost',
      httpStatus: 503,
      providerCode: 'lookup_required'
    })
  ])('ends the managed attempt on %s without executing again', async (error) => {
    const execute = vi.fn(async () => {
      throw error
    })
    await expect(
      runLlmCallWithActivity({
        ctx: { runId: 'managed-unknown-run', sendEvent: () => undefined },
        runId: 'managed-unknown-run',
        system: 'system',
        user: 'user',
        telemetry: managedTelemetry,
        maxAttempts: 2,
        classifyRetry: classifyManagedLlmRetry,
        execute
      })
    ).rejects.toThrow(error.message)
    expect(execute).toHaveBeenCalledTimes(1)
  })

  it('records scripted structured output activity and llm io', async () => {
    const events: AiRunEvent[] = []
    const llmIoRecords: AiLlmIoRecord[] = []

    const result = await runStructuredChatWithActivity({
      ctx: {
        runId: 'run-1',
        sendEvent: (event) => events.push(event),
        recordLlmIo: (record) => llmIoRecords.push(record)
      },
      runId: 'run-1',
      system: 'system prompt',
      user: 'user prompt',
      telemetry: {
        caller: 'human.brain',
        schemaName: 'human_brain_decision',
        providerKind: 'openai-compatible',
        modelName: 'scripted-llm',
        baseUrl: 'https://scripted.local/v1',
        streamingMode: 'force_non_stream',
        attempt: 1,
        contextBudgetSnapshot: {
          evaluationId: 'budget-1',
          basis: 'usage_plus_delta',
          budgetTokens: 1234,
          contextWindowTokens: 204800,
          hasCompressibleHistory: true,
          usageAvailable: true,
          lastBrainInputTokens: 1000,
          deltaTokenEstimate: 234
        }
      },
      execute: async () => ({
        output: {
          ok: true
        },
        usage: {
          inputTokens: 100,
          outputTokens: 10,
          cachedInputTokens: 40,
          cacheHitRate: 0.4,
          source: 'response_metadata'
        },
        responseMetadata: {
          usage: {
            prompt_tokens: 100
          }
        },
        usageMetadata: {
          input_tokens: 100
        }
      })
    })

    expect(result.output).toEqual({ ok: true })
    expect(events.filter((event) => event.type === 'activity')).toHaveLength(2)
    expect(llmIoRecords).toHaveLength(1)
    expect(llmIoRecords[0]).toMatchObject({
      caller: 'human.brain',
      schemaName: 'human_brain_decision',
      providerKind: 'openai-compatible',
      contextBudgetSnapshot: {
        evaluationId: 'budget-1',
        basis: 'usage_plus_delta',
        budgetTokens: 1234,
        contextWindowTokens: 204800,
        hasCompressibleHistory: true,
        usageAvailable: true,
        lastBrainInputTokens: 1000,
        deltaTokenEstimate: 234
      },
      stablePrefixHash: expect.any(String),
      dynamicContextHash: expect.any(String),
      usage: {
        cachedInputTokens: 40
      },
      responseMetadata: {
        usage: {
          prompt_tokens: 100
        }
      },
      usageMetadata: {
        input_tokens: 100
      }
    })
  })

  it('records streamed text deltas and stream metadata', async () => {
    const events: AiRunEvent[] = []
    const llmIoRecords: AiLlmIoRecord[] = []

    const result = await runLlmCallWithActivity({
      ctx: {
        runId: 'run-2',
        sendEvent: (event) => events.push(event),
        recordLlmIo: (record) => llmIoRecords.push(record)
      },
      runId: 'run-2',
      taskId: 'task-1',
      system: 'system prompt',
      user: 'user prompt',
      telemetry: {
        actionType: 'llm_text_output',
        caller: 'human.mouth',
        schemaName: 'human_mouth_markdown',
        modelName: 'scripted-llm',
        baseUrl: 'https://scripted.local/v1',
        streamingMode: 'force_stream',
        attempt: 1,
        contextBudgetSnapshot: {
          evaluationId: 'budget-ignore-1',
          basis: 'usage_plus_delta',
          budgetTokens: 999,
          contextWindowTokens: 204800,
          hasCompressibleHistory: true,
          usageAvailable: true,
          lastBrainInputTokens: 900,
          deltaTokenEstimate: 99
        }
      },
      execute: async (observer) => {
        observer.onDelta?.('Hello')
        observer.onDelta?.(' world')
        return {
          output: 'Hello world',
          rawText: 'Hello world',
          streamed: true
        }
      }
    })

    expect(result.output).toBe('Hello world')

    const streamEvents = events.filter((event) => event.type === 'llm_stream_delta')
    expect(streamEvents).toHaveLength(2)
    expect(streamEvents[0]).toMatchObject({
      type: 'llm_stream_delta',
      runId: 'run-2',
      taskId: 'task-1',
      caller: 'human.mouth',
      chunkIndex: 1,
      text: 'Hello',
      internal: true
    })

    const completedActivity = events
      .filter((event) => event.type === 'activity')
      .find((event) => event.type === 'activity' && event.status === 'completed')
    expect(completedActivity).toMatchObject({
      type: 'activity',
      actionType: 'llm_text_output',
      status: 'completed',
      details: {
        streamingMode: 'force_stream',
        streamed: true,
        chunkCount: 2
      }
    })

    expect(llmIoRecords).toHaveLength(1)
    expect(llmIoRecords[0]).toMatchObject({
      caller: 'human.mouth',
      schemaName: 'human_mouth_markdown',
      rawText: 'Hello world',
      streamingMode: 'force_stream',
      streamed: true,
      chunkCount: 2,
      status: 'completed'
    })
    expect(llmIoRecords[0]?.contextBudgetSnapshot).toBeUndefined()
  })

  it('records failed human.brain llm io with context budget snapshot', async () => {
    const events: AiRunEvent[] = []
    const llmIoRecords: AiLlmIoRecord[] = []

    await expect(
      runStructuredChatWithActivity({
        ctx: {
          runId: 'run-3',
          sendEvent: (event) => events.push(event),
          recordLlmIo: (record) => llmIoRecords.push(record)
        },
        runId: 'run-3',
        system: 'system prompt',
        user: 'user prompt',
        telemetry: {
          caller: 'human.brain',
          schemaName: 'human_brain_decision',
          providerKind: 'openai-compatible',
          modelName: 'scripted-llm',
          baseUrl: 'https://scripted.local/v1',
          streamingMode: 'force_non_stream',
          attempt: 1,
          contextBudgetSnapshot: {
            evaluationId: 'budget-2',
            basis: 'usage_plus_delta',
            budgetTokens: 2345,
            contextWindowTokens: 204800,
            hasCompressibleHistory: false,
            usageAvailable: true,
            lastBrainInputTokens: 2000,
            deltaTokenEstimate: 345
          }
        },
        execute: async () => {
          throw new Error('structured_output_failed')
        }
      })
    ).rejects.toThrow('structured_output_failed')

    expect(llmIoRecords[0]).toMatchObject({
      caller: 'human.brain',
      schemaName: 'human_brain_decision',
      contextBudgetSnapshot: {
        evaluationId: 'budget-2',
        basis: 'usage_plus_delta',
        budgetTokens: 2345,
        contextWindowTokens: 204800,
        hasCompressibleHistory: false,
        usageAvailable: true,
        lastBrainInputTokens: 2000,
        deltaTokenEstimate: 345
      },
      status: 'failed',
      reason: 'structured_output_failed'
    })
    const failedActivity = events
      .filter((event) => event.type === 'activity')
      .find((event) => event.type === 'activity' && event.status === 'failed')
    expect(failedActivity).toMatchObject({
      type: 'activity',
      actionType: 'llm_structured_output',
      status: 'failed',
      details: {
        reason: 'unexpected_error'
      }
    })
  })

  it('emits retry process events with the provider error message', async () => {
    useRetryClock()
    const events: AiRunEvent[] = []
    let callCount = 0

    const pending = runLlmCallWithActivity({
      ctx: {
        runId: 'run-4',
        sendEvent: (event) => events.push(event)
      },
      runId: 'run-4',
      system: 'system prompt',
      user: 'user prompt',
      telemetry: {
        actionType: 'llm_text_output',
        caller: 'human.mouth',
        schemaName: 'human_mouth_markdown',
        modelName: 'scripted-llm',
        baseUrl: 'https://scripted.local/v1',
        streamingMode: 'force_non_stream'
      },
      maxAttempts: AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
      classifyRetry: classifyLlmRetry,
      execute: async () => {
        callCount += 1
        if (callCount === 1) {
          throw {
            status: 429,
            response: { status: 429, data: { error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded' } } }
          }
        }
        return {
          output: 'ok',
          rawText: 'ok'
        }
      }
    })
    await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS)
    const result = await pending

    expect(result.output).toBe('ok')
    expect(callCount).toBe(2)
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'assistant_process_group_started',
        kind: 'retry',
        display: {
          kind: 'retry',
          attempt: 1,
          maxAttempts: 5,
          message: 'Rate limit exceeded'
        }
      })
    )
    expect(events).toContainEqual(
      expect.objectContaining({
        type: 'assistant_process_item_started',
        display: {
          kind: 'retry',
          attempt: 1,
          maxAttempts: 5,
          message: 'Rate limit exceeded'
        }
      })
    )
  })

  it('uses one fixed five-second wait and at most five automatic retries for every retryable cause', async () => {
    useRetryClock()
    try {
      const events: AiRunEvent[] = []
      const calls: number[] = []
      const errors: unknown[] = [
        new ManagedAdmissionRejection('settlement_in_progress', '请求处理中'),
        new LlmProviderError({ message: '连接中断', providerCode: 'incomplete', retryable: true, diagnostics: { transport: true } }),
        new ManagedAdmissionRejection('model_concurrency_limited', '模型请求排队中'),
        { status: 429, response: { status: 429, data: { error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded' } } } },
        new LlmProviderError({ message: '模型返回内容不完整', providerCode: 'invalid_output', retryable: true })
      ]
      const pending = runLlmCallWithActivity({
        ctx: { runId: 'run-fixed-retry', sendEvent: (event) => events.push(event) },
        runId: 'run-fixed-retry',
        system: 'system prompt',
        user: 'user prompt',
        telemetry: {
          actionType: 'llm_text_output',
          caller: 'human.mouth',
          schemaName: 'human_mouth_markdown',
          modelName: 'scripted-llm',
          baseUrl: 'https://scripted.local/v1',
          streamingMode: 'force_non_stream'
        },
        maxAttempts: AI_LLM_CALL_MAX_RETRY_ATTEMPTS,
        classifyRetry: (error) =>
          error instanceof ManagedAdmissionRejection || error instanceof LlmProviderError
            ? classifyManagedLlmRetry(error)
            : classifyLlmRetry(error),
        execute: async () => {
          calls.push(calls.length + 1)
          const error = errors[calls.length - 1]
          if (error) throw error
          return { output: 'ok', rawText: 'ok' }
        }
      })

      await vi.advanceTimersByTimeAsync(0)
      expect(calls).toEqual([1])
      for (let attempt = 1; attempt <= AI_LLM_CALL_MAX_RETRY_ATTEMPTS; attempt++) {
        await vi.advanceTimersByTimeAsync(RETRY_INTERVAL_MS - 1)
        expect(calls).toHaveLength(attempt)
        await vi.advanceTimersByTimeAsync(1)
        expect(calls).toHaveLength(attempt + 1)
      }
      await expect(pending).resolves.toMatchObject({ output: 'ok' })
      expect(calls).toEqual([1, 2, 3, 4, 5, 6])
      const retries = events.filter(
        (event) => event.type === 'assistant_process_group_started' && event.display.kind === 'retry'
      )
      expect(retries.map((event) => event.display)).toEqual(
        [1, 2, 3, 4, 5].map((attempt) =>
          expect.objectContaining({ kind: 'retry', attempt, maxAttempts: 5 })
        )
      )
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })
})
