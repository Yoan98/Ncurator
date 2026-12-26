import { rendererThresholdMs, type RendererMetric } from '../../../shared/clientPerformance'

let visibleSince = 0

function report(metric: RendererMetric, start: number, duration: number): void {
  if (duration < rendererThresholdMs[metric] || document.hidden || start < visibleSince) return
  try {
    window.api.reportSlowOperation(metric, performance.timeOrigin + start, duration)
  } catch {
    // A closing window may already have lost its IPC bridge.
  }
}

export function observeClientPerformance(): void {
  document.addEventListener('visibilitychange', () => {
    visibleSince = performance.now()
  })
  for (const options of [
    { type: 'event', durationThreshold: rendererThresholdMs.click },
    { type: 'long-animation-frame' }
  ]) {
    if (!PerformanceObserver.supportedEntryTypes.includes(options.type)) continue
    const observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        if (options.type === 'long-animation-frame') {
          report('frame', entry.startTime, entry.duration)
        } else if (entry.name === 'click' || entry.name === 'keydown' || entry.name === 'input') {
          report(entry.name, entry.startTime, entry.duration)
        }
      }
    })
    observer.observe(options)
  }
}

export function measurePartnerSwitch(start: number): void {
  report('partnerSwitch', start, performance.now() - start)
}
