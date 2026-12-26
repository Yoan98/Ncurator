import { AIMessage, AIMessageChunk } from '@langchain/core/messages'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createChatModel } from '../../../../src/main/services/llm/chatModel'
import { AI_LLM_CALL_RETRY_INTERVAL_MS } from '../../../../src/main/services/ai/constants'
import { createAiLlmExecutor, type AiLlmDriver } from '../../../../src/main/services/ai/llmExecutor'
import type { AiLlmStreamingMode, LlmRuntimeConfig } from '../../../../src/shared/types'

vi.mock('../../../../src/main/services/llm/chatModel', () => ({ createChatModel: vi.fn() }))

const config: LlmRuntimeConfig = {
  id: 'config-1',
  name: 'config',
  providerKind: 'openai-compatible',
  base_url: 'https://example.test/v1',
  model_name: 'model',
  api_key: 'key'
}

const run = async (driver?: AiLlmDriver, mode: AiLlmStreamingMode = 'force_stream') => {
  const executor = createAiLlmExecutor({
    eventCtx: { runId: 'run-1', sendEvent: () => undefined },
    defaultStreamingMode: mode,
    getConfig: async () => config,
    saveConfig: async () => undefined,
    checkCancelled: () => undefined,
    driver
  })
  return await executor.chatTools({
    caller: 'human.brain',
    messages: [],
    tools: []
  })
}

describe('ai llm finish reason', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.resetAllMocks()
  })

  it('retries a completed stream with usage but no text or calls', async () => {
    vi.useFakeTimers()
    let attempts = 0
    const stream = async function* () {
      attempts++
      yield new AIMessageChunk({
        content: attempts === 1 ? '' : 'done',
        response_metadata: { finish_reason: 'stop' }
      })
      yield new AIMessageChunk({
        content: '',
        usage_metadata: { input_tokens: 5, output_tokens: 6, total_tokens: 11 }
      })
    }
    vi.mocked(createChatModel).mockReturnValue({ bindTools: () => ({ stream }) } as never)
    const pending = run()
    await vi.advanceTimersByTimeAsync(AI_LLM_CALL_RETRY_INTERVAL_MS - 1)
    expect(attempts).toBe(1)
    await vi.advanceTimersByTimeAsync(1)
    expect((await pending).message.content).toBe('done')
    expect(attempts).toBe(2)
  })

  it('fails after five retries for whitespace-only non-streaming responses', async () => {
    vi.useFakeTimers()
    const invoke = vi.fn(async () => new AIMessage('  \n'))
    vi.mocked(createChatModel).mockReturnValue({ bindTools: () => ({ invoke }) } as never)
    const failed = expect(run(undefined, 'force_non_stream')).rejects.toMatchObject({
      providerCode: 'invalid_output'
    })
    await vi.advanceTimersByTimeAsync(5 * AI_LLM_CALL_RETRY_INTERVAL_MS)
    await failed
    expect(invoke).toHaveBeenCalledTimes(6)
  })

  it.each(['content_filter', 'length'])('keeps %s before trailing usage frames', async (reason) => {
    const stream = async function* () {
      yield new AIMessageChunk({ content: '', response_metadata: { finish_reason: reason } })
      yield new AIMessageChunk({ content: '' })
    }
    vi.mocked(createChatModel).mockReturnValue({ bindTools: () => ({ stream }) } as never)
    expect((await run()).finishReason).toBe(reason)
    expect(createChatModel).toHaveBeenCalledOnce()
  })

  it('leaves calls without text to the brain, including calls needing repair', async () => {
    for (const message of [
      new AIMessage({ content: '', tool_calls: [{ id: '1', name: 'read_file', args: {} }] }),
      new AIMessage({
        content: '',
        invalid_tool_calls: [{ id: '2', name: 'read_file', args: '{' }]
      })
    ]) {
      const chatTools = vi.fn(async () => ({ message }))
      expect((await run({ chatTools })).finishReason).toBe('tool_calls')
      expect(chatTools).toHaveBeenCalledOnce()
    }
  })

  it('treats a normally closed response without provider finish_reason as stop', async () => {
    const result = await run({
      chatTools: async () => ({
        message: new AIMessage({ content: 'complete answer' }),
        rawText: 'complete answer',
        streamed: true
      })
    })
    expect(result.finishReason).toBe('stop')
  })

  it('preserves max_tokens as a length termination', async () => {
    const result = await run({
      chatTools: async () => ({
        message: new AIMessage({ content: 'partial answer' }),
        rawText: 'partial answer',
        streamed: true,
        responseMetadata: { finish_reason: 'max_tokens' }
      })
    })
    expect(result.finishReason).toBe('length')
  })

  it('infers tool_calls only after the complete response has an assembled tool call', async () => {
    const result = await run({
      chatTools: async () => ({
        message: new AIMessage({
          content: 'I will inspect it',
          tool_calls: [{ id: 'call-1', name: 'read_file', args: {}, type: 'tool_call' }]
        }),
        streamed: true
      })
    })
    expect(result.finishReason).toBe('tool_calls')
  })
})
