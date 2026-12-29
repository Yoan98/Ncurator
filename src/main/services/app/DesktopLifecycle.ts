import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { productName } from '../../../shared/appPreferences'
import { AppShutdownCoordinator } from '../AppShutdownCoordinator'
import { AppErrorLogService } from '../logging/AppErrorLogService'
import { ClientPerformanceLog } from '../logging/ClientPerformanceLog'
import type { AppStartupLog } from '../logging/AppStartupLog'
import { AppUpdateService } from '../update/AppUpdateService'
import { getAppRuntime } from './AppRuntime'
import { mainText } from './i18n'

const FIRST_FRAME_TIMEOUT_MS = 10_000
const UI_FLUSH_TIMEOUT_MS = 2_000

export class DesktopLifecycle {
  readonly shutdown = new AppShutdownCoordinator()
  readonly performanceLog = new ClientPerformanceLog(app.getPath('userData'), app.getVersion())
  readonly errors = new AppErrorLogService({
    userDataPath: app.getPath('userData'),
    appVersion: app.getVersion()
  })
  readonly updates = new AppUpdateService({
    shutdownApp: () => {
      this.installing = true
      return this.prepareShutdown()
    },
    onInstallFailure: (error) => {
      this.log.write('update install failed')
      this.errors.write({ module: 'update-install', error })
      app.quit()
    }
  })
  private readonly stopping = new AbortController()
  private shutdownPromise?: Promise<void>
  private allowQuit = false
  private installing = false
  private reopen = false
  private focusOnShow = false
  private windowState: 'initial' | 'loading' | 'shown' | 'closing' | 'closed' = 'initial'
  private workbench = false
  private ready = false
  private fatal = false
  private mainWindow?: BrowserWindow
  private flushSequence = 0
  private pendingFlush?: Promise<void>

  constructor(readonly log: AppStartupLog) {}

  get signal(): AbortSignal {
    return this.stopping.signal
  }

  get window(): BrowserWindow | undefined {
    return this.mainWindow?.isDestroyed() ? undefined : this.mainWindow
  }

  listen(): void {
    this.shutdown.register({ name: 'client-performance', dispose: () => this.performanceLog.dispose() })
    this.shutdown.register({
      name: 'auxiliary-windows',
      dispose: () => {
        // A modal child may veto close while a confirmation is pending.
        for (const window of BrowserWindow.getAllWindows()) {
          if (window !== this.mainWindow && !window.isDestroyed()) window.destroy()
        }
      }
    })
    process.on('uncaughtException', (error) => this.processError('uncaughtException', error))
    process.on('unhandledRejection', (reason) =>
      this.processError(
        'unhandledRejection',
        reason instanceof Error ? reason : new Error('Unhandled promise rejection')
      )
    )
    app.on('before-quit', (event) => {
      if (this.allowQuit) return
      event.preventDefault()
      if (this.signal.aborted) return
      void this.prepareShutdown().then(() => {
        if (this.installing) return
        if (this.reopen && this.updates.downloaded) {
          void this.updates.quitAndInstall()
          return
        }
        app.quit()
      })
    })
    app.on('window-all-closed', () => {
      if (process.platform !== 'darwin' && !this.signal.aborted) app.quit()
    })
    app.once('will-quit', () => {
      if (this.reopen && !this.installing && !this.updates.downloaded) {
        this.log.write('relaunch scheduled')
        // Do not replay the original launch's authorization URL.
        app.relaunch({ args: app.isPackaged ? [] : [app.getAppPath()] })
      }
    })
    app.once('quit', (_event, code) => this.log.write(`quit code=${code}`))
  }

  private processError(event: string, error: Error): void {
    if (event === 'uncaughtException' && !this.ready && !this.signal.aborted) {
      this.fail('startup', error)
      return
    }
    this.errors.write({ module: 'main-process', error, context: { event } })
  }

  restart(): void {
    if (this.signal.aborted) return
    this.reopen = true
    app.quit()
  }

  async openStartupLog(): Promise<boolean> {
    return shell.openPath(this.log.filePath).then((error) => !error, () => false)
  }

  markReady(workbench = true): void {
    this.workbench = workbench
    this.ready = true
    this.log.write('services ready')
  }

  activate(createWindow: () => BrowserWindow): void {
    if (this.signal.aborted) {
      if (!this.installing && !this.fatal && !this.reopen) {
        this.reopen = true
        this.log.write('reopen requested during shutdown')
      }
      return
    }
    const window = this.window
    if (window) {
      if (this.windowState === 'loading') {
        this.focusOnShow = true
        return
      }
      // A Dock click during the macOS save can keep this same window open.
      this.windowState = 'shown'
      this.log.write(`activate main window id=${window.id} minimized=${window.isMinimized()}`)
      if (window.isMinimized()) window.restore()
      window.show()
      window.focus()
      return
    }
    this.focusOnShow = true
    if (this.windowState === 'initial') return
    if (process.platform === 'darwin') {
      createWindow()
    } else {
      this.log.write('missing main window on activation')
      this.reopen = true
      app.quit()
    }
  }

  bindWindow(window: BrowserWindow, workbench: boolean): void {
    this.mainWindow = window
    this.workbench = workbench
    this.windowState = 'loading'
    const id = window.id
    this.log.write(`main window created id=${id} workbench=${workbench}`)
    const show = (): void => {
      if (
        this.signal.aborted ||
        this.fatal ||
        this.windowState !== 'loading' ||
        window.isDestroyed()
      )
        return
      this.windowState = 'shown'
      if (this.focusOnShow || process.env.NCURATOR_E2E_WINDOW_MODE === 'visible') {
        this.focusOnShow = false
        window.show()
        window.focus()
      } else if (!window.isVisible() && !window.isMinimized()) {
        window.showInactive()
      }
    }
    const timer = setTimeout(() => {
      if (this.signal.aborted || this.windowState !== 'loading') return
      this.log.write(`first frame timeout id=${id}`)
      show()
    }, FIRST_FRAME_TIMEOUT_MS)
    window.once('ready-to-show', () => {
      clearTimeout(timer)
      this.log.write(`first frame ready id=${id}`)
      show()
    })
    window.once('show', () => this.log.write(`main window visible id=${id}`))
    const updateVisibility = (): void => {
      if (window === this.mainWindow && !this.signal.aborted)
        this.performanceLog.setVisible(window.isVisible() && !window.isMinimized())
    }
    window.on('show', updateVisibility)
    window.on('hide', updateVisibility)
    window.on('minimize', updateVisibility)
    window.on('restore', updateVisibility)
    window.webContents.on('render-process-gone', (_event, details) => {
      if (this.signal.aborted || this.windowState === 'closing' || details.reason === 'clean-exit')
        return
      this.log.write(`renderer gone id=${id} reason=${details.reason} code=${details.exitCode}`)
      this.fail('renderer', new Error(`Renderer process exited: ${details.reason}`))
    })
    window.on('close', (event) => {
      if (this.allowQuit) return
      if (process.platform === 'darwin' && this.windowState === 'closing' && !this.pendingFlush)
        return
      event.preventDefault()
      if (this.windowState === 'closing' || this.signal.aborted) return
      this.windowState = 'closing'
      this.log.write(`main window close requested id=${id}`)
      if (process.platform === 'darwin') {
        void this.flushWorkbench().then(() => {
          if (this.windowState === 'closing' && !window.isDestroyed() && !this.signal.aborted)
            window.close()
        })
        return
      }
      // The crawler and other auxiliary windows may outlive the main window.
      window.hide()
      app.quit()
    })
    window.once('closed', () => {
      clearTimeout(timer)
      this.log.write(`main window closed id=${id}`)
      if (this.mainWindow !== window) return
      this.performanceLog.setVisible(false)
      this.mainWindow = undefined
      this.windowState = 'closed'
      if (!this.signal.aborted && process.platform !== 'darwin') {
        // Normal Windows closes already went through before-quit.
        this.reopen = this.ready
        app.quit()
      }
    })
  }

  fail(stage: 'database' | 'startup' | 'renderer', error: Error): void {
    if (this.fatal || this.signal.aborted) return
    this.fatal = true
    const detail = this.log.failure(stage, error)
    this.errors.write({ module: stage, error, context: { event: 'fatal' } })
    const message = mainText(stage === 'renderer' ? 'rendererFailure' : stage === 'database' ? 'databaseFailure' : 'startupFailure')
    const title = productName(getAppRuntime().distribution)
    if (!app.isReady()) {
      dialog.showErrorBox(title, message + ' ' + detail)
      app.quit()
      return
    }
    const action = dialog.showMessageBoxSync({
      type: 'error',
      title,
      message,
      detail,
      buttons: [mainText('openStartupLog'), mainText('restartApp'), mainText('appQuit')],
      cancelId: 2
    })
    if (action === 1) this.restart()
    else if (action === 0) {
      void this.openStartupLog().then((opened) => {
        if (!opened) dialog.showErrorBox(title, mainText('logUnavailable'))
        app.quit()
      })
    } else app.quit()
  }

  prepareShutdown(): Promise<void> {
    this.shutdownPromise ??= this.dispose()
    return this.shutdownPromise
  }

  private async dispose(): Promise<void> {
    this.log.write(`shutdown started update=${this.installing}`)
    this.stopping.abort()
    await this.flushWorkbench()
    const failures = await this.shutdown.shutdown()
    for (const failure of failures) {
      this.log.write(`shutdown task failed name=${failure.name}`)
      this.errors.write({
        module: 'shutdown',
        error: failure.error,
        context: { task: failure.name }
      })
    }
    this.allowQuit = true
    this.log.write(`shutdown complete failures=${failures.length}`)
  }

  private flushWorkbench(): Promise<void> {
    if (this.pendingFlush) return this.pendingFlush
    const window = this.window
    if (
      !this.workbench ||
      !this.ready ||
      this.fatal ||
      !window ||
      window.webContents.isDestroyed()
    ) {
      return Promise.resolve()
    }
    const requestId = `workbench-flush-${++this.flushSequence}`
    const contents = window.webContents
    this.pendingFlush = new Promise<void>((resolve) => {
      const finish = (): void => {
        ipcMain.removeListener('workbench-ui-flush-complete', onComplete)
        clearTimeout(timer)
        resolve()
      }
      const onComplete = (event: Electron.IpcMainEvent, id: string): void => {
        if (id === requestId && event.sender === contents) {
          this.log.write('workbench flushed')
          finish()
        }
      }
      const timer = setTimeout(() => {
        this.log.write('workbench flush timeout')
        finish()
      }, UI_FLUSH_TIMEOUT_MS)
      ipcMain.on('workbench-ui-flush-complete', onComplete)
      try {
        contents.send('workbench-ui-flush-request', requestId)
      } catch {
        finish()
      }
    }).finally(() => {
      this.pendingFlush = undefined
    })
    return this.pendingFlush
  }
}
