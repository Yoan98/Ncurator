import type { BackgroundTasks } from './BackgroundTasks'
import type { BrowserStagehandAction } from '../types'

// A task can have several successive model runs and many independent shells.
// Only the active task owner may admit new work. An old shell keeps the same
// (eventually sealed) object, never a lookup that can reopen a retired task.
export class EngineTask {
  readonly writes: ReturnType<BackgroundTasks['writerScope']>
  readonly candidates = new Map<string, {
    tabId: string
    pageVersion: string
    action: BrowserStagehandAction
  }>()
  private readonly controller = new AbortController()
  readonly signal = this.controller.signal
  private readonly pending = new Set<Promise<void>>()
  private sealed = false

  constructor(
    readonly id: string,
    tasks: BackgroundTasks,
    partnerId: string,
    ownerRunId: string = id
  ) {
    this.writes = tasks.writerScope(partnerId, ownerRunId)
  }

  get closed() {
    return this.sealed
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.sealed) throw new Error('RUN_CLOSED')
    const { promise, resolve } = Promise.withResolvers<void>()
    this.pending.add(promise)
    try {
      return await work()
    } finally {
      this.pending.delete(promise)
      resolve()
    }
  }

  seal() {
    this.sealed = true
    this.writes.seal()
  }

  cancel() {
    this.seal()
    this.controller.abort()
    this.candidates.clear()
  }

  async close() {
    this.seal()
    await Promise.all(this.pending)
    this.candidates.clear()
  }
}

export type AiRunResourceReleaser = {
  id: string
  releaseRun: (runId: string) => Promise<void>
}

export class AiRunResourceManager {
  private readonly releasers = new Map<string, AiRunResourceReleaser>()
  private readonly releasePromises = new Map<string, Promise<void>>()

  public constructor(releasers: readonly AiRunResourceReleaser[] = []) {
    for (const releaser of releasers) this.register(releaser)
  }

  public register(releaser: AiRunResourceReleaser): void {
    const id = String(releaser.id || '').trim()
    if (!id) throw new Error('run resource releaser id is required')
    if (typeof releaser.releaseRun !== 'function') {
      throw new Error(`run resource releaser is invalid: ${id}`)
    }
    if (this.releasers.has(id)) {
      throw new Error(`run resource releaser already registered: ${id}`)
    }
    this.releasers.set(id, { id, releaseRun: releaser.releaseRun })
  }

  public releaseRun(runId: string): Promise<void> {
    const normalizedRunId = String(runId || '').trim()
    if (!normalizedRunId) return Promise.resolve()

    const existing = this.releasePromises.get(normalizedRunId)
    if (existing) return existing

    const releasePromise = this.releaseAll(normalizedRunId).finally(() => {
      this.releasePromises.delete(normalizedRunId)
    })
    this.releasePromises.set(normalizedRunId, releasePromise)
    return releasePromise
  }

  private async releaseAll(runId: string): Promise<void> {
    const entries = [...this.releasers.values()]
    const results = await Promise.allSettled(
      entries.map(async (releaser) => {
        await releaser.releaseRun(runId)
      })
    )

    results.forEach((result, index) => {
      if (result.status !== 'rejected') return
      console.error('[AI-RUN-RESOURCE] release failed', {
        resourceId: entries[index]?.id || 'unknown',
        runId,
        error: result.reason
      })
    })
  }
}
