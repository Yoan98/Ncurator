import type { Page } from 'playwright'
import type { EmbeddingRuntimeSnapshot } from '../../../src/shared/types'
import {
  countProcessThreads,
  findEmbeddingRuntimeProcess,
  parseEmbeddingRuntimeBudgetFromCommand,
  summarizeDirectChildren
} from '../core/processThreads.mjs'

export type EmbeddingRuntimeThreadMeasurement = {
  pid: number
  before: number
  after: number
  delta: number
  intraOpNumThreads: number | null
}

const TITLE_SEARCH_INTERVAL_MS = 500
const THREAD_SAMPLE_INTERVAL_MS = 250

const wait = async (ms: number): Promise<void> => {
  await new Promise((resolve) => setTimeout(resolve, ms))
}

const isPageClosedError = (error: unknown): boolean => {
  const message = error instanceof Error ? error.message : String(error)
  return /Target page, context or browser has been closed|Target closed|Page closed/i.test(message)
}

const readEmbeddingRuntimeSnapshot = async (
  page: Page
): Promise<EmbeddingRuntimeSnapshot | null> => {
  if (page.isClosed()) return null
  try {
    return await page.evaluate(async () => await window.api.getEmbeddingStatus())
  } catch (error) {
    if (page.isClosed() || isPageClosedError(error)) return null
    throw error
  }
}

export const waitForEmbeddingReady = async (page: Page, timeoutMs = 60_000): Promise<void> => {
  await page.waitForFunction(
    async () => (await window.api.getEmbeddingStatus()).status === 'ready',
    undefined,
    { timeout: timeoutMs }
  )
}

export const waitForEmbeddingRuntimeProcessGone = async (input: {
  pid: number
  timeoutMs?: number
}): Promise<void> => {
  const deadline = Date.now() + (input.timeoutMs || 10_000)
  while (Date.now() < deadline) {
    try {
      process.kill(input.pid, 0)
    } catch {
      return
    }
    await wait(20)
  }
  throw new Error(`embedding runtime pid ${String(input.pid)} did not exit`)
}

export const measureEmbeddingRuntimeThreadDelta = async (input: {
  page: Page
  electronPid: number
  excludePid?: number
  timeoutMs?: number
}): Promise<EmbeddingRuntimeThreadMeasurement> => {
  const deadline = Date.now() + (input.timeoutMs || 60_000)
  let pid = 0
  let before: number | null = null
  let intraOpNumThreads: number | null = null
  let readyAt: number | null = null
  let after = 0
  let lastSnapshot: EmbeddingRuntimeSnapshot | null = null
  let lastTitleSearchAt = 0
  let lastThreadSampleAt = 0
  let lastThreads = 0
  let sawNonReady = false
  let previousStartupThreads = 0
  let stableReadySamples = 0

  while (Date.now() < deadline) {
    if (input.page.isClosed()) {
      throw new Error('embedding runtime measurement stopped because the page closed')
    }
    const snapshot = await readEmbeddingRuntimeSnapshot(input.page)
    if (!snapshot) {
      throw new Error('embedding runtime measurement stopped because the page closed')
    }
    lastSnapshot = snapshot
    const snapshotPid = snapshot.pid && snapshot.pid !== input.excludePid ? snapshot.pid : 0
    let titled: { pid: number; command?: string } | null = null
    if (!snapshotPid && Date.now() - lastTitleSearchAt >= TITLE_SEARCH_INTERVAL_MS) {
      lastTitleSearchAt = Date.now()
      titled = findEmbeddingRuntimeProcess(input.electronPid, input.excludePid)
    }
    const resolvedPid = snapshotPid || titled?.pid || 0
    if (resolvedPid) {
      pid = resolvedPid
      intraOpNumThreads =
        snapshot.intraOpNumThreads > 0
          ? snapshot.intraOpNumThreads
          : (parseEmbeddingRuntimeBudgetFromCommand(titled?.command)?.intraOpNumThreads ??
            intraOpNumThreads)
      const now = Date.now()
      // macOS may expose the PID before Electron has created its utility process threads.
      // Measure a stable pre-ready baseline, excluding the transient single-thread launch.
      const samplingStartup =
        process.platform === 'darwin' && before === null && snapshot.status !== 'ready'
      const readyOnMac = process.platform === 'darwin' && snapshot.status === 'ready'
      if (
        samplingStartup ||
        (readyOnMac && readyAt === null) ||
        now - lastThreadSampleAt >= THREAD_SAMPLE_INTERVAL_MS ||
        lastThreads === 0
      ) {
        try {
          lastThreads = countProcessThreads(resolvedPid)
          lastThreadSampleAt = now
          // Count only fresh OS samples. A transient worker spike must not define the ready count.
          if (readyOnMac) {
            stableReadySamples = lastThreads === after ? stableReadySamples + 1 : 1
            after = lastThreads
          }
        } catch {
          await wait(10)
          continue
        }
      }
      const threads = lastThreads
      if (snapshot.status !== 'ready') {
        sawNonReady = true
        if (samplingStartup) {
          if (threads > 1 && threads === previousStartupThreads) before = threads
          previousStartupThreads = threads
        } else if (process.platform !== 'darwin') {
          before = before === null ? threads : Math.min(before, threads)
        }
        stableReadySamples = 0
        readyAt = null
      } else {
        if (before === null) before = threads
        if (!readyOnMac) after = Math.max(after, threads)
        if (readyAt === null) readyAt = Date.now()
        const settleMs = sawNonReady ? 400 : 600
        if (readyOnMac ? stableReadySamples >= 3 : Date.now() - readyAt >= settleMs) {
          return {
            pid,
            before,
            after,
            delta: after - before,
            intraOpNumThreads
          }
        }
      }
    }
    await wait(10)
  }

  throw new Error(
    `embedding runtime process was not measured under electron pid ${String(input.electronPid)}: ${JSON.stringify(
      {
        snapshot: lastSnapshot,
        children: summarizeDirectChildren(input.electronPid)
      }
    )}`
  )
}
