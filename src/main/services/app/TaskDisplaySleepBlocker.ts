import { subscribeMediaRenderActivity } from '../media/RenderQueue'
import { systemSuspendMonitor } from './systemSuspend'

type DisplayState = {
  enabled: boolean
  running: boolean
  rendering: boolean
  locked: boolean
  suspended: boolean
}

/** One main-process request covers all partners, background jobs and media exports. */
export class TaskDisplaySleepBlocker {
  private readonly state: DisplayState = {
    enabled: false,
    running: false,
    rendering: false,
    locked: false,
    suspended: false
  }
  private id?: number
  private disposed = false

  constructor(private readonly blocker: Pick<Electron.PowerSaveBlocker, 'start' | 'stop'>) {}

  update(change: Partial<DisplayState>): void {
    if (this.disposed) return
    const { enabled, running, rendering, locked, suspended } = Object.assign(this.state, change)
    const needed = enabled && !locked && !suspended && (running || rendering)
    try {
      // Electron can return 0 for the first request.
      if (needed && this.id === undefined) {
        this.id = this.blocker.start('prevent-display-sleep')
      } else if (!needed && this.id !== undefined) {
        this.blocker.stop(this.id)
        this.id = undefined
      }
    } catch (error) {
      // A power-management failure must not interrupt the user's task.
      console.error('[DISPLAY-SLEEP]', error)
    }
  }

  dispose(): void {
    this.update({ enabled: false })
    this.disposed = true
  }
}

export function watchTaskDisplaySleep(
  display: TaskDisplaySleepBlocker,
  power: Electron.PowerMonitor
): () => void {
  const lock = () => display.update({ locked: true })
  const unlock = () => display.update({ locked: false })
  power.on('lock-screen', lock)
  power.on('unlock-screen', unlock)
  display.update({
    locked: power.getSystemIdleState(1) === 'locked',
    suspended: systemSuspendMonitor.suspended
  })
  const stopSuspend = systemSuspendMonitor.onSuspend(() => display.update({ suspended: true }))
  const stopResume = systemSuspendMonitor.onResume(() => display.update({ suspended: false }))
  const stopRender = subscribeMediaRenderActivity((rendering) => display.update({ rendering }))
  return () => {
    display.dispose()
    power.off('lock-screen', lock)
    power.off('unlock-screen', unlock)
    stopSuspend()
    stopResume()
    stopRender()
  }
}
