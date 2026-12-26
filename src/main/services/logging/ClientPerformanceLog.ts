import path from 'node:path'
import { rendererThresholdMs, type RendererMetric } from '../../../shared/clientPerformance'
import { systemSuspendMonitor } from '../app/systemSuspend'
import { appendDiagnosticLine } from './appendDiagnosticLine'

const thresholdMs = {
  ...rendererThresholdMs,
  mainLoop: 100,
  partnerOpen: 200,
  history: 200,
  runSummaries: 200
}
type Metric = keyof typeof thresholdMs
type Summary = { count: number; maxMs: number; peakAt: string }
const PROBE_MS = 50

/** Only slow samples enter the fixed set of counters. Never retain IPC payloads or user data. */
export class ClientPerformanceLog {
  private readonly file: string
  private readonly summaries = new Map<Metric, Summary>()
  private readonly writer = setInterval(() => this.flush(), 60_000).unref()
  private readonly stopSuspend = systemSuspendMonitor.onSuspend(() => this.resetProbe())
  private readonly stopResume = systemSuspendMonitor.onResume(() => this.resetProbe())
  private probe?: NodeJS.Timeout
  private visible = false
  private visibleSince = Infinity

  constructor(
    userData: string,
    private readonly version: string
  ) {
    this.file = path.join(userData, 'logs', 'performance.log')
  }

  setVisible(visible: boolean): void {
    if (this.visible === visible) return
    this.visible = visible
    this.resetProbe()
  }

  private resetProbe(): void {
    clearInterval(this.probe)
    this.visibleSince = Infinity
    if (!this.visible || systemSuspendMonitor.suspended) return
    this.visibleSince = Date.now()
    let previous = performance.now()
    this.probe = setInterval(() => {
      const now = performance.now()
      const delay = now - previous - PROBE_MS
      previous = now
      if (delay >= thresholdMs.mainLoop) this.record('mainLoop', Date.now() - delay, delay)
    }, PROBE_MS).unref()
  }

  renderer(metric: RendererMetric, startedAt: number, durationMs: number): void {
    if (typeof metric !== 'string' || !Object.hasOwn(rendererThresholdMs, metric)) return
    if (!Number.isFinite(durationMs)) return
    this.record(metric, startedAt, durationMs)
  }

  record(metric: Metric, startedAt: number, durationMs = Date.now() - startedAt): void {
    if (
      !Number.isFinite(durationMs) ||
      durationMs < thresholdMs[metric] ||
      !Number.isFinite(startedAt) ||
      startedAt < this.visibleSince ||
      startedAt + durationMs > Date.now() + 1000
    ) return
    const sample = this.summaries.get(metric) ?? { count: 0, maxMs: 0, peakAt: '' }
    sample.count++
    if (Math.round(durationMs) > sample.maxMs) {
      sample.maxMs = Math.round(durationMs)
      sample.peakAt = new Date(startedAt).toISOString()
    }
    this.summaries.set(metric, sample)
  }

  private flush(): void {
    if (!this.summaries.size) return
    const line = JSON.stringify({
      time: new Date().toISOString(),
      pid: process.pid,
      version: this.version,
      platform: process.platform,
      slow: Object.fromEntries(this.summaries)
    })
    this.summaries.clear()
    appendDiagnosticLine(this.file, line + '\n')
  }

  dispose(): void {
    this.stopSuspend()
    this.stopResume()
    this.setVisible(false)
    clearInterval(this.writer)
    this.flush()
  }
}
