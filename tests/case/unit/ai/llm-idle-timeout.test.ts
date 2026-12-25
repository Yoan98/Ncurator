import { afterEach, describe, expect, it, vi } from 'vitest'
import { withAbortTimeout } from '../../../../src/main/services/ai/llmExecutor'
import { AI_LLM_CALL_IDLE_TIMEOUT_MS } from '../../../../src/main/services/ai/constants'
import { systemSuspendMonitor, SYSTEM_SUSPEND_INTERRUPT_THRESHOLD_MS } from '../../../../src/main/services/app/systemSuspend'
import { isSystemSuspendInterruption } from '../../../../src/main/services/ai/errors'
import { isCancelledError } from '../../../../src/main/services/ai/utils/runFailure'

afterEach(() => {
  vi.useRealTimers()
  systemSuspendMonitor.markResume(Date.now())
})

describe('desktop idle watchdog (withAbortTimeout)', () => {
  it('uses 240 seconds, larger than the server 180-second idle timeout so the server reports first', () => {
    expect(AI_LLM_CALL_IDLE_TIMEOUT_MS).toBe(240_000)
    expect(AI_LLM_CALL_IDLE_TIMEOUT_MS).toBeGreaterThan(180_000)
  })

  it('resets the idle deadline whenever an output chunk arrives, so long streaming completes', async () => {
    vi.useFakeTimers()
    let finish!: (value: string) => void
    let touch!: () => void
    const pending = withAbortTimeout({
      timeoutMs: 1_000,
      execute: async (_signal, onActivity) => {
        touch = onActivity
        return await new Promise<string>((resolve) => { finish = resolve })
      }
    })
    await vi.advanceTimersByTimeAsync(0)
    // 5 个间隔各 900ms 的活跃输出：总时长 4500ms 远超 1000ms 空闲阈值，但从未空闲超时。
    for (let index = 0; index < 5; index++) {
      vi.advanceTimersByTime(900)
      touch!()
    }
    finish!('done')
    await expect(pending).resolves.toBe('done')
  })

  it('fails with llm_call_timeout after the full idle interval without any activity', async () => {
    vi.useFakeTimers()
    let aborted = false
    const pending = withAbortTimeout({
      timeoutMs: 1_000,
      execute: async (signal) => {
        signal.addEventListener('abort', () => { aborted = true }, { once: true })
        return await new Promise<never>(() => undefined)
      }
    })
    const outcome = pending.then(() => undefined, (error: unknown) => error)
    vi.advanceTimersByTime(999)
    expect(aborted).toBe(false)
    vi.advanceTimersByTime(1)
    const error = await outcome
    expect(error).toMatchObject({ message: 'llm_call_timeout', code: 'TIMEOUT' })
    expect(aborted).toBe(true)
  })

  it('keeps system suspend as a process interruption instead of an idle timeout', async () => {
    vi.useFakeTimers()
    const outcome = withAbortTimeout({
      timeoutMs: 10_000,
      execute: async () => await new Promise<never>(() => undefined)
    }).then(() => undefined, (error: unknown) => error)
    systemSuspendMonitor.markSuspend(1_000)
    systemSuspendMonitor.markResume(1_000 + SYSTEM_SUSPEND_INTERRUPT_THRESHOLD_MS + 1)
    const error = await outcome
    expect(isSystemSuspendInterruption(error)).toBe(true)
  })

  it('keeps external cancellation separate from timeout', async () => {
    const controller = new AbortController()
    const pending = withAbortTimeout({
      timeoutMs: 60_000,
      externalSignal: controller.signal,
      execute: async (signal) => await new Promise<never>((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true })
      })
    })
    controller.abort()
    const error = await pending.then(() => undefined, (reason: unknown) => reason)
    expect(isCancelledError(error)).toBe(true)
  })
})