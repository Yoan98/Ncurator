import { AIMessage } from '@langchain/core/messages'
import { estimateMessagesForContext } from '../../../../src/main/services/ai/human/memory/multimodal'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS,
  resolveRetainedUserTokens,
  resolveEffectiveContextWindowTokens,
  resolveModelContextTokens
} from '../../../../src/main/services/ai/human/constants'

describe('ai unit context window resolve', () => {
  it('counts structured calls even when the reply has no text', () => {
    const message = new AIMessage({
      content: '',
      tool_calls: [{ id: 'call', name: 'file_edit', args: { content: 'x'.repeat(4000) } }]
    })
    expect(estimateMessagesForContext([message])).toBeGreaterThan(1000)
  })

  it('defaults unknown or invalid model context to 256k', () => {
    expect(resolveModelContextTokens()).toBe(DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS)
    expect(resolveModelContextTokens(0)).toBe(DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS)
    expect(resolveModelContextTokens(-1)).toBe(DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS)
    expect(resolveModelContextTokens(Number.NaN)).toBe(DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS)
  })

  it('applies 80% utilization and caps at 256k', () => {
    expect(resolveEffectiveContextWindowTokens()).toBe(204_800)
    expect(resolveEffectiveContextWindowTokens(32_000)).toBe(25_600)
    expect(resolveEffectiveContextWindowTokens(131_072)).toBe(104_857)
    expect(resolveEffectiveContextWindowTokens(600_000)).toBe(256_000)
    expect(resolveEffectiveContextWindowTokens(1_000_000)).toBe(256_000)
    expect(resolveEffectiveContextWindowTokens(256_000)).toBe(204_800)
  })

  it('caps user snapshots at 20K and 10% of the effective window', () => {
    expect(resolveRetainedUserTokens(204_800)).toBe(20_000)
    expect(resolveRetainedUserTokens(25_600)).toBe(2_560)
    expect(resolveRetainedUserTokens(256_000)).toBe(20_000)
  })
})
