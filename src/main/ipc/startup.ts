import { app, ipcMain } from 'electron'
import { APP_QUIT_CHANNEL, APP_STARTUP_GET_STATUS_CHANNEL } from '../../shared/constants'
import type { AppStartupStatus, StartupAction, StartupStage } from '../../shared/types'
import type { DesktopLifecycle } from '../services/app/DesktopLifecycle'
import { getAppRuntime } from '../services/app/AppRuntime'
import { mainText } from '../services/app/i18n'

function startupReason(stage: StartupStage, detail: string): string {
  if (/SQLITE_BUSY|SQLITE_LOCKED/.test(detail)) return mainText('databaseLocked')
  if (/SQLITE_CORRUPT|SQLITE_NOTADB/.test(detail)) return mainText('databaseDamaged')
  if (/SQLITE_CANTOPEN/.test(detail)) return mainText('cannotOpen')
  if (/ENOSPC|SQLITE_FULL/.test(detail)) return mainText('diskFull')
  if (/EACCES|EPERM|SQLITE_READONLY/.test(detail)) return mainText('accessDenied')
  const label = mainText(stage === 'workbench' ? 'rendererFailure' : `${stage}Failure`)
  return detail ? `${label} · ${detail.slice(0, 160)}` : label
}

// Available before SQLite opens. The renderer receives the current stage even if it
// subscribed late. Only the completion promise authorizes mounting the application.
export function registerStartup(lifecycle: DesktopLifecycle) {
  const { log } = lifecycle
  let stage: StartupStage = 'database'
  let since = performance.now()
  let resolve!: (status: AppStartupStatus) => void
  const result = new Promise<AppStartupStatus>((done) => {
    resolve = done
  })
  const progress = () => {
    lifecycle.window?.webContents.send('startup-progress', { stage, ...getAppRuntime() })
  }
  const finish = () =>
    log.write(`completed stage=${stage} duration=${Math.round(performance.now() - since)}ms`)
  const advance = (next: StartupStage) => {
    finish()
    stage = next
    since = performance.now()
    log.write(`starting stage=${stage}`)
    progress()
  }
  log.write('starting stage=database')
  ipcMain.handle(APP_STARTUP_GET_STATUS_CHANNEL, () => {
    progress()
    return result.then((status) => ({ ...status, ...getAppRuntime() }))
  })
  ipcMain.handle(
    'app-error-log-renderer',
    (_event, payload: { message?: string; stack?: string }) => {
      const error = new Error(String(payload?.message || 'Renderer error'))
      if (typeof payload?.stack === 'string' && payload.stack) error.stack = payload.stack
      lifecycle.errors.write({ module: 'renderer', error })
      return { success: true }
    }
  )
  ipcMain.handle(APP_QUIT_CHANNEL, () => app.quit())
  ipcMain.handle('startup-action', (event, action: StartupAction, detail?: string) => {
    if (event.sender !== lifecycle.window?.webContents) return false
    switch (action) {
      case 'log':
        return lifecycle.openStartupLog()
      case 'restart':
        lifecycle.restart()
        break
      case 'slow':
      case 'timeout':
        log.write(`${action} stage=${stage}`)
        break
      case 'ready':
        finish()
        break
      case 'failed':
        return log.failure(stage, new Error(typeof detail === 'string' ? detail : '')).slice(0, 200)
      default:
        return false
    }
    return true
  })
  return {
    advance,
    ready(status: AppStartupStatus) {
      advance('workbench')
      lifecycle.markReady(status.mode === 'normal')
      resolve(status)
    },
    fail(error: Error) {
      if (lifecycle.signal.aborted) return
      if (!lifecycle.window || stage === 'workbench') {
        lifecycle.fail('startup', error)
        return
      }
      const detail = log.failure(stage, error)
      lifecycle.errors.write({ module: 'startup', error, context: { stage } })
      resolve({ mode: 'failed', reason: startupReason(stage, detail), ...getAppRuntime() })
    }
  }
}
