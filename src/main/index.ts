import { initializeAppMenu } from './services/app/AppMenu'
import { startSystemSuspendMonitor } from './services/app/systemSuspend'
import { TaskDisplaySleepBlocker, watchTaskDisplaySleep } from './services/app/TaskDisplaySleepBlocker'
import { configureServiceEnvironment, getAppRuntime, initializeAppRuntime, usesLocalService } from './services/app/AppRuntime'
import {
  applyAppearance,
  applyWindowChrome,
  getResolvedAppTheme,
  seedAppThemePreference,
  subscribeAppearance,
  watchSystemAppearance,
  windowChrome
} from './services/app/AppearanceService'
import { readStoredAppTheme } from './services/app/AppearancePreference'
import { downloadPageUrl } from '../shared/appPreferences'
import { app, dialog, shell, BrowserWindow, ipcMain, screen, powerMonitor, powerSaveBlocker } from 'electron'
import { join } from 'path'
import { fileURLToPath } from 'node:url'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import icon from '../../resources/icon.png?asset'
import { registerHandlers, registerOpenExternalHandler } from './ipc/handlers'
import { registerPreviewHandlers, registerPreviewScheme } from './ipc/preview'
import { desktopProtocolLink } from './ipc/desktopAccount'
import { cancelDomesticDesktopAuthorization, currentTelemetryUserNo } from './services/officialApi/desktopAccount'
import { IngestionService } from './services/ingestion/loader'
import { DEFAULT_EMBEDDING_MODEL_NAME, EmbeddingService } from './services/vector/EmbeddingService'
import { EmbeddingRuntimeClient } from './services/vector/runtime/EmbeddingRuntimeClient'
import { resolveOrtThreadBudget } from './services/vector/indexSpeed'
import { StorageService } from './services/storage/StorageService'
import { ModelService } from './services/model/ModelService'
import { VectorModelDownloadService } from './services/model/VectorModelDownloadService'
import { globalShortcut } from 'electron'
import { loadRootEnvOnce } from './utils/rootEnv'
import { BrowserEmbedService } from './services/browser/BrowserEmbedService'
import { CdpEndpointService } from './services/browser/CdpEndpointService'
import { configureDrawingHost } from './services/media/engine/ElectronDrawingHost'
import { createWebCrawlerService } from './services/webCrawler/createWebCrawlerService'
import { ElectronWebCrawlerBrowserHost } from './services/webCrawler/ElectronWebCrawlerBrowserHost'
import { APP_ID } from '../shared/constants'
import { registerStartup } from './ipc/startup'
import type { AiLlmIoRecord, AppStartupStatus } from '../shared/types'
import { getModelsPath, syncUserDataPathFromElectron } from './utils/paths'
import { EmbeddingModelService } from './services/vector/EmbeddingModelService'
import { terminalSessionManager } from './services/ai/human/tools/terminal/TerminalSessionManager'
import { DesktopLifecycle } from './services/app/DesktopLifecycle'
import { AppStartupLog } from './services/logging/AppStartupLog'
import { AiPerformanceLog } from './services/logging/AiPerformanceLog'
import { TerminalResourceLog } from './services/logging/TerminalResourceLog'
import { SystemNotificationService } from './services/SystemNotificationService'
import { TelemetryService } from './services/telemetry/TelemetryService'
import { prepareUserDataDirectory } from './services/storage/userDataDirectory'
import { DatabaseVersionTooNewError } from './services/storage/sqlite/SqliteCore'
import { WpsSyncService } from './services/wps/WpsSyncService'
import { setOfficeFileWriteListener } from './services/wps/officeFileWriteNotify'

registerPreviewScheme()

if (!app.isPackaged) {
  loadRootEnvOnce()
  configureServiceEnvironment()
}

const developmentRendererUrl = is.dev ? process.env.ELECTRON_RENDERER_URL : undefined
try {
  const override = process.env.NCURATOR_USER_DATA_PATH?.trim()
  const directory = override || prepareUserDataDirectory(
    app.getPath('appData'),
    app.isPackaged ? 'production' : usesLocalService() ? 'local' : 'dev'
  )
  app.setPath('userData', directory)
  app.setPath('sessionData', directory)
} catch (error) {
  const chinese = Intl.DateTimeFormat().resolvedOptions().locale.startsWith('zh')
  const advice = chinese
    ? '请完全退出旧版后重试。如果新旧数据目录都有文件，请先备份并联系支持，切勿删除或合并目录。'
    : 'Quit the previous app and retry. If both folders contain data, back them up and contact support. Do not delete or merge them.'
  dialog.showErrorBox(
    chinese ? '无法打开用户数据目录' : 'Cannot open the data folder',
    advice + '\n\n' + (error instanceof Error ? error.message : String(error))
  )
  process.exit(1)
}
syncUserDataPathFromElectron()
const startupLog = new AppStartupLog(app.getPath('userData'), app.getVersion())
const singleInstanceLock = process.env.NCURATOR_E2E_OBSERVER
  ? true
  : app.requestSingleInstanceLock()

const INITIAL_WINDOW_WIDTH = 1600
const INITIAL_WINDOW_HEIGHT = 820
const MIN_WINDOW_WIDTH = 1400
const MIN_WINDOW_HEIGHT = 800

function getInitialWindowBounds(): { width: number; height: number; x: number; y: number } {
  const { workArea } = screen.getPrimaryDisplay()
  const width = Math.min(INITIAL_WINDOW_WIDTH, Math.max(MIN_WINDOW_WIDTH, workArea.width))
  const height = Math.min(INITIAL_WINDOW_HEIGHT, Math.max(MIN_WINDOW_HEIGHT, workArea.height))
  const x = workArea.x + Math.max(0, Math.round((workArea.width - width) / 2))
  const y = workArea.y + Math.max(0, Math.round((workArea.height - height) / 2))

  return {
    width,
    height,
    x,
    y
  }
}

function attachDarwinLiveResizeThrottle(mainWindow: BrowserWindow): void {
  // macOS live-resize 时系统改窗口快于 Chromium 出帧，会露出底色空白。
  // 拦截 will-resize 并限到 ~60fps 自行 setBounds，减轻 Electron 29+ 的排队丢帧（Windows 无效，不启用）。
  let lastAppliedAt = 0
  let applying = false
  mainWindow.on('will-resize', (event, newBounds) => {
    event.preventDefault()
    if (applying || mainWindow.isDestroyed()) return
    const now = performance.now()
    if (now - lastAppliedAt < 1000 / 60) return
    lastAppliedAt = now
    applying = true
    try {
      mainWindow.setBounds(newBounds)
    } finally {
      applying = false
    }
  })
}

/** 可信指针移动：走原生输入管线，Blink 会据此更新 hover 与 cursor 状态。 */
function injectTrustedPointerMove(win: BrowserWindow): boolean {
  if (win.isDestroyed()) return false
  const cursor = screen.getCursorScreenPoint()
  const bounds = win.getContentBounds()
  const x = Math.round(cursor.x - bounds.x)
  const y = Math.round(cursor.y - bounds.y)
  if (x < 0 || y < 0 || x >= bounds.width || y >= bounds.height) return false
  // 同一坐标的移动可能被当 no-op 丢掉，先偏 1px 再回到原位。
  const jitter = x + 1 < bounds.width ? 1 : -1
  win.webContents.sendInputEvent({ type: 'mouseEnter', x, y })
  win.webContents.sendInputEvent({ type: 'mouseMove', x: x + jitter, y })
  win.webContents.sendInputEvent({ type: 'mouseMove', x, y })
  return true
}

/**
 * macOS 跨显示器拖动窗口后，Chromium 的几何与光标状态需要重新同步：
 * Chrome 内核跨屏后要重算 DPI/窗口几何，而 macOS 的光标由 NSTrackingArea 的
 * cursorUpdate 驱动，窗口换屏后可能不再收到该事件，表现为 hover 正常但鼠标
 * 形状永远是箭头。这里先做 1px 位移强制重算几何，再补焦点与可信指针移动；
 * 光标本身由渲染层通过 `window-cursor-nudge` 反复触发（见 main.tsx）。
 */
function resyncPointerTracking(
  win: BrowserWindow,
  options: { ensureWindowFocus: boolean } = { ensureWindowFocus: true }
): void {
  if (process.platform !== 'darwin' || win.isDestroyed()) return
  if (win.isFullScreen() || win.isMinimized()) return

  if (options.ensureWindowFocus && !win.isFocused()) win.focus()

  const bounds = win.getBounds()
  try {
    win.setBounds({ ...bounds, x: bounds.x + 1 })
  } catch {
    // 1px 位移只是强制重算，失败也不影响后续补焦点。
  }
  setTimeout(() => {
    if (win.isDestroyed()) return
    try {
      win.setBounds(bounds)
    } catch {
      // Keep the nudged position; 1px is harmless.
    }
    injectTrustedPointerMove(win)
    setTimeout(() => injectTrustedPointerMove(win), 320)
    setTimeout(() => injectTrustedPointerMove(win), 980)
  }, 40)
}

function createWindow(lifecycle: DesktopLifecycle, workbench: boolean): BrowserWindow {
  const initialWindowBounds = getInitialWindowBounds()
  const chrome = windowChrome(getResolvedAppTheme())

  // Create the browser window.
  const mainWindow = new BrowserWindow({
    ...initialWindowBounds,
    minWidth: MIN_WINDOW_WIDTH,
    minHeight: MIN_WINDOW_HEIGHT,
    show: false,
    autoHideMenuBar: true,
    // 窗口底色与内容同色：macOS live-resize 时 OS 先填充的一帧不会露出对比色；
    // 同时与启动画面底色一致，冷启动首帧不会先闪一层别的颜色。
    backgroundColor: chrome.background,
    ...(process.platform === 'darwin'
      ? {
          titleBarStyle: 'hiddenInset',
          trafficLightPosition: { x: 16, y: 16 },
          // macOS 默认首击未激活窗口只激活窗口、不进入页面，标题栏拖动区因此拖不动
          // （窗口又用 showInactive 显示）。开启首击透传，切回应用后直接按住顶部即可拖动。
          acceptFirstMouse: true
        }
      : {}),
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: chrome.background,
            symbolColor: chrome.symbol,
            height: 36
          }
        }
      : {}),
    ...(process.platform === 'linux' ? { icon } : {}),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })
  lifecycle.bindWindow(mainWindow, workbench)
  if (process.platform === 'darwin') attachDarwinLiveResizeThrottle(mainWindow)

  // Only the workbench owns this surface. Embedded web pages have separate WebContents.
  mainWindow.webContents.on('did-create-window', (overlay, details) => {
    if (details.frameName !== 'ncurator-overlay' || details.url !== 'about:blank') return
    const sync = () => {
      if (!mainWindow.isDestroyed() && !overlay.isDestroyed())
        overlay.setBounds(mainWindow.getContentBounds())
    }
    const hide = () => {
      if (!overlay.isDestroyed()) overlay.hide()
    }
    const show = () => {
      if (!overlay.isDestroyed() && mainWindow.isVisible()) {
        sync()
        overlay.show()
      }
    }
    overlay.setMenu(null)
    overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
    overlay.webContents.on('will-navigate', (event) => event.preventDefault())
    mainWindow.on('resize', sync).on('move', sync).on('hide', hide).on('show', show)
    overlay.once('closed', () => {
      mainWindow.off('resize', sync).off('move', sync).off('hide', hide).off('show', show)
      if (!mainWindow.isDestroyed() && mainWindow.isVisible() && mainWindow.isFocused())
        mainWindow.webContents.focus()
    })
    show()
  })
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (workbench && details.url === 'about:blank' && details.frameName === 'ncurator-overlay') {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          ...mainWindow.getContentBounds(),
          parent: mainWindow,
          frame: false,
          transparent: true,
          backgroundColor: '#00000000',
          skipTaskbar: true,
          show: false,
          resizable: false,
          minimizable: false,
          maximizable: false,
          fullscreenable: false,
          hasShadow: false,
          webPreferences: { nodeIntegration: false, contextIsolation: true, sandbox: true }
        }
      }
    }
    try {
      const parsed = new URL(details.url)
      if (parsed.protocol === 'ncurator:') {
        return { action: 'deny' }
      }
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        shell.openExternal(parsed.toString()).catch((error) => {
          console.error('[WINDOW-OPEN] Failed to open external URL:', error)
        })
      }
    } catch (error) {
      console.error('[WINDOW-OPEN] Invalid URL:', error)
    }
    return { action: 'deny' }
  })

  mainWindow.webContents.once('preload-error', (_event, _path, error) => {
    lifecycle.fail('renderer', error)
  })
  const load = developmentRendererUrl
    ? mainWindow.loadURL(developmentRendererUrl)
    : mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  void load.then(async () => {
    if (mainWindow.isDestroyed()) return
    const started = await mainWindow.webContents.executeJavaScript(
      'Boolean(window.api && document.documentElement.dataset.ncBoot)'
    )
    if (!started) throw new Error('Application entry script did not start')
  }).catch((error: Error) => {
    if (!mainWindow.isDestroyed()) lifecycle.fail('renderer', error)
  })

  const resolveWindowDisplayId = (): number => {
    const bounds = mainWindow.getBounds()
    return screen.getDisplayNearestPoint({
      x: bounds.x + Math.round(bounds.width / 2),
      y: bounds.y + Math.round(bounds.height / 2)
    }).id
  }
  let windowDisplayId = resolveWindowDisplayId()
  mainWindow.on('moved', () => {
    const nextDisplayId = resolveWindowDisplayId()
    if (nextDisplayId === windowDisplayId) return
    windowDisplayId = nextDisplayId
    mainWindow.webContents.send('window-pointer-resync', { reason: 'display-move' })
    setTimeout(() => resyncPointerTracking(mainWindow), 80)
  })
  // 启动时窗口可能恢复到副屏（上次的位置），同样可能带着失效的光标状态。
  // 这里不补窗口焦点，避免破坏开机自启 / 自动化时的静默显示。
  mainWindow.on('show', () => {
    if (resolveWindowDisplayId() === screen.getPrimaryDisplay().id) return
    setTimeout(() => {
      if (mainWindow.isDestroyed()) return
      resyncPointerTracking(mainWindow, { ensureWindowFocus: false })
      mainWindow.webContents.send('window-pointer-resync', { reason: 'show' })
    }, 120)
  })

  globalShortcut.register('F12', () => {
    if (mainWindow.isDestroyed()) return
    const wc = mainWindow.webContents

    if (wc.isDevToolsOpened()) {
      wc.closeDevTools()
    } else {
      wc.openDevTools({ mode: 'right' })
    }
  })

  mainWindow.once('closed', () => globalShortcut.unregister('F12'))
  return mainWindow
}

if (!singleInstanceLock) {
  startupLog.write('single instance already running')
  app.quit()
} else {
  const lifecycle = new DesktopLifecycle(startupLog)
  const { shutdown: shutdownCoordinator, errors: errorLogService, updates: appUpdateService } = lifecycle
  lifecycle.listen()
  const startup = registerStartup(lifecycle)
  lifecycle.log.write('single instance acquired')
  seedAppThemePreference(readStoredAppTheme())
  let appStartupStatus: AppStartupStatus = { mode: 'normal', ...getAppRuntime() }
  let deliverDesktopLink: ((link: string) => void) | undefined
  let browserEmbedService: BrowserEmbedService | undefined

  function createMainWindow(): BrowserWindow {
    const window = createWindow(lifecycle, appStartupStatus.mode === 'normal')
    browserEmbedService?.attachWindow(window)
    return window
  }

  function showDesktopWindow(): void {
    lifecycle.activate(createMainWindow)
  }

  if (developmentRendererUrl) {
    lifecycle.signal.addEventListener('abort', cancelDomesticDesktopAuthorization, { once: true })
  }
  if (process.env.NCURATOR_E2E_OBSERVER) {
    ;(
      globalThis as typeof globalThis & {
        __NCURATOR_E2E_PREPARE_SHUTDOWN__?: () => Promise<void>
      }
    ).__NCURATOR_E2E_PREPARE_SHUTDOWN__ = () => lifecycle.prepareShutdown()
  }

  function openDesktopLink(args: string[]) {
    const link = desktopProtocolLink(args)
    if (link && getAppRuntime().distribution === 'domestic') {
      if (!lifecycle.signal.aborted) deliverDesktopLink?.(link)
      showDesktopWindow()
    }
  }

  app.on('open-url', (event, url) => {
    event.preventDefault()
    openDesktopLink([url])
  })
  app.on('second-instance', (_event, args) => {
    lifecycle.log.write('second instance')
    if (args.some((value) => /^ncurator:/i.test(value))) openDesktopLink(args)
    else showDesktopWindow()
  })

  app.on('activate', showDesktopWindow)

  app.whenReady().then(async () => {
    if (lifecycle.signal.aborted) return
    lifecycle.log.write('electron ready')
    startSystemSuspendMonitor({
      onSuspend: (listener) => {
        powerMonitor.on('suspend', listener)
      },
      onResume: (listener) => {
        powerMonitor.on('resume', listener)
      }
    })
    const startupStartedAt = Date.now()
    /** 启动耗时打点：`[STARTUP] <ms> <label>` 打在终端里，用来定位冷启动慢在哪一段。 */
    const markStartup = (label: string): void => {
      console.log('[STARTUP]', `${Date.now() - startupStartedAt}ms`, label)
    }
    initializeAppRuntime(app.getPreferredSystemLanguages())
    // The preference was seeded from disk before this point; resolve it once the OS is readable.
    applyAppearance()
    watchSystemAppearance()
    // Only the main window owns themed native chrome; auxiliary windows stay transparent.
    subscribeAppearance(() => {
      if (lifecycle.window) applyWindowChrome(lifecycle.window)
    })
    if (getAppRuntime().distribution === 'domestic') {
      if (app.isPackaged && process.platform === 'win32') app.setAsDefaultProtocolClient('ncurator')
      if (process.platform !== 'darwin') openDesktopLink(process.argv.slice(1))
    }
    appStartupStatus = { mode: 'normal', ...getAppRuntime() }
    initializeAppMenu()
    // Set app user model id for windows
    electronApp.setAppUserModelId(APP_ID)

    // Default open or close DevTools by F12 in development
    // and ignore CommandOrControl + R in production.
    // see https://github.com/alex8088/electron-toolkit/tree/master/packages/utils
    app.on('browser-window-created', (_, window) => {
      optimizer.watchWindowShortcuts(window)
    })

    app.on('child-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
      lifecycle.log.write(
        `child gone type=${details.type} reason=${details.reason} code=${details.exitCode}`
      )
      errorLogService.write({
        module: 'electron-child-process',
        error: 'Electron child process exited',
        context: {
          event: 'child-process-gone',
          type: details.type,
          reason: details.reason,
          exitCode: details.exitCode
        }
      })
    })
    appUpdateService.initialize()
    const disposePreview = registerPreviewHandlers(() => lifecycle.window)
    shutdownCoordinator.register({ name: 'file-previews', dispose: disposePreview })
    const mainWindow = createMainWindow()
    markStartup('window created')
    mainWindow.once('ready-to-show', () => markStartup('window ready-to-show'))
    // Let the independent HTML splash render before synchronous SQLite migrations.
    await new Promise<void>((resolve) => {
      mainWindow.webContents.once('dom-ready', () => resolve())
      mainWindow.once('closed', () => resolve())
    })
    if (lifecycle.signal.aborted) return
    const storageService = StorageService.getInstance({ errorLogService })
    try {
      lifecycle.log.write('database opening')
      await storageService.initialize()
      lifecycle.log.write('database ready')
    } catch (error) {
      if (!(error instanceof DatabaseVersionTooNewError)) throw error
      lifecycle.log.write('database update required')
      appStartupStatus = {
        mode: 'update_required',
        databaseVersion: error.databaseVersion,
        supportedDatabaseVersion: error.supportedDatabaseVersion,
        ...getAppRuntime(),
        downloadPageUrl: downloadPageUrl(getAppRuntime())
      }
      errorLogService.write({
        module: 'sqlite-migration',
        error,
        context: { event: 'database-version-too-new' }
      })
      registerOpenExternalHandler()
      startup.ready(appStartupStatus)
      appUpdateService.checkForUpdatesOnLaunch()
      return
    }

    if (lifecycle.signal.aborted) return
    shutdownCoordinator.register({
      name: 'workspace-index-jobs',
      dispose: () => storageService.failInterruptedWorkspaceIndexJobs()
    })
    markStartup('storage initialized')
    lifecycle.log.write('storage initialized')
    startup.advance('settings')
    const appSettings = await storageService.appSettings.get()
    if (lifecycle.signal.aborted) return
    const taskDisplay = new TaskDisplaySleepBlocker(powerSaveBlocker)
    const stopDisplayWatch = watchTaskDisplaySleep(taskDisplay, powerMonitor)
    taskDisplay.update({ enabled: appSettings.keepScreenOnDuringTasks })
    shutdownCoordinator.register({ name: 'task-display-sleep', dispose: stopDisplayWatch })
    initializeAppRuntime(app.getPreferredSystemLanguages(), appSettings)
    // SQLite is authoritative: carry the saved preference over the first-frame copy.
    seedAppThemePreference(appSettings.theme)
    applyAppearance()
    appStartupStatus = { mode: 'normal', ...getAppRuntime() }
    initializeAppMenu()
    startup.advance('services')
    const ingestionService = IngestionService.getInstance()
    const embeddingService = new EmbeddingService({
      executor: new EmbeddingRuntimeClient({
        entryPath: fileURLToPath(new URL('./embeddingRuntimeProcess.js', import.meta.url)),
        modelsPath: getModelsPath(),
        modelName: DEFAULT_EMBEDDING_MODEL_NAME,
        threadBudget: resolveOrtThreadBudget(appSettings.knowledgeIndexSpeed),
        errorLogService
      }),
      modelName: DEFAULT_EMBEDDING_MODEL_NAME
    })
    const modelService = ModelService.getInstance()
    const vectorModelDownloadService = VectorModelDownloadService.getInstance({
      modelService,
      embeddingService
    })
    const embeddingModelService = new EmbeddingModelService({
      indexJobStore: storageService.workspaceIndexJob,
      settingsStore: storageService.embeddingSettings,
      documentsStore: storageService.documents,
      embeddingService,
      createLocalExecutor: async (modelName) =>
        new EmbeddingRuntimeClient({
          entryPath: fileURLToPath(new URL('./embeddingRuntimeProcess.js', import.meta.url)),
          modelsPath: getModelsPath(),
          modelName,
          threadBudget: resolveOrtThreadBudget(
            (await storageService.appSettings.get()).knowledgeIndexSpeed
          ),
          errorLogService
        })
    })
    shutdownCoordinator.register({
      name: 'embedding-service',
      dispose: () => embeddingModelService.close()
    })
    void embeddingModelService.initialize().catch((error: Error) => {
      errorLogService.write({ module: 'embedding-configuration', error })
    })

    ipcMain.handle('window-cursor-nudge', (event) => {
      const target = BrowserWindow.fromWebContents(event.sender)
      return { sent: target ? injectTrustedPointerMove(target) : false }
    })
    const systemNotificationService = new SystemNotificationService({
      settingsStore: storageService.appSettings,
      partnerStore: storageService.partner,
      getMainWindow: () => {
        if (lifecycle.signal.aborted) return null
        if (!lifecycle.window) showDesktopWindow()
        return lifecycle.window ?? null
      }
    })
    const cdpEndpointService = new CdpEndpointService()
    shutdownCoordinator.register({ name: 'cdp-endpoint', dispose: () => cdpEndpointService.dispose() })
    configureDrawingHost(cdpEndpointService)
    const browser = new BrowserEmbedService(
      lifecycle.window ?? mainWindow,
      cdpEndpointService,
      storageService.browserTabs,
      errorLogService
    )
    browserEmbedService = browser
    shutdownCoordinator.register({ name: 'browser-embed-service', dispose: () => browser.dispose() })
    if (process.env.NCURATOR_E2E_OBSERVER) {
      ;(
        globalThis as typeof globalThis & {
          __NCURATOR_E2E_BROWSER_USE_RUN__?: BrowserEmbedService['run']
        }
      ).__NCURATOR_E2E_BROWSER_USE_RUN__ = (input) => browser.run(input)
    }
    const telemetryService = new TelemetryService({
      userDataPath: app.getPath('userData'),
      appVersion: app.getVersion(),
      isPackaged: app.isPackaged,
      readUserNo: currentTelemetryUserNo
    })
    const webCrawlerBaseDirectory = join(app.getPath('userData'), 'web-crawler')
    const webCrawlerBrowserHost = new ElectronWebCrawlerBrowserHost(cdpEndpointService)
    const webCrawlerService = createWebCrawlerService({
      appRootPath: app.getAppPath(),
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      sidecarEnv: {
        CRAWL4_AI_BASE_DIRECTORY: webCrawlerBaseDirectory
      },
      resolveCdpConnection: () => {
        lifecycle.log.write('crawler connection requested')
        return webCrawlerBrowserHost.getConnection()
      }
    })

    shutdownCoordinator.register({ name: 'telemetry', dispose: () => telemetryService.dispose() })
    AiPerformanceLog.configure(app.getPath('userData'))
    terminalSessionManager.resourceLog = new TerminalResourceLog(app.getPath('userData'), app.getVersion())
    shutdownCoordinator.register({
      name: 'terminal-session-manager',
      dispose: () => terminalSessionManager.dispose()
    })
    shutdownCoordinator.register({
      name: 'crawler-window',
      dispose: () => webCrawlerBrowserHost.close()
    })
    shutdownCoordinator.register({ name: 'web-crawler', dispose: () => webCrawlerService.close() })

    deliverDesktopLink = registerHandlers({
      currentWindow: () => lifecycle.window,
      performanceLog: lifecycle.performanceLog,
      shutdownSignal: lifecycle.signal,
      shutdownCoordinator,
      taskDisplay,
      rendererUrl: developmentRendererUrl,
      onDevelopmentLogin: developmentRendererUrl ? showDesktopWindow : undefined,
      ingestionService,
      embeddingService,
      embeddingModelService,
      storageService,
      modelService,
      vectorModelDownloadService,
      browserEmbedService,
      webCrawlerService,
      systemNotificationService,
      telemetryService,
      errorLogService,
      recordLlmIo:
        process.env.NCURATOR_E2E_OBSERVER === '1'
          ? (record: AiLlmIoRecord) => {
              BrowserWindow.getAllWindows().forEach((window) => {
                if (!window.webContents.isDestroyed()) {
                  window.webContents.send('e2e-llm-io', record)
                }
              })
            }
          : undefined
    })
    startup.ready(appStartupStatus)
    markStartup('ipc handlers ready')

    const wpsSyncService = new WpsSyncService({
      onNotice: (notice) =>
        BrowserWindow.getAllWindows().forEach((window) => {
          if (!window.webContents.isDestroyed())
            window.webContents.send('wps-integration-notice', notice)
        })
    })
    setOfficeFileWriteListener({
      navigate: (filePath, target, open) => wpsSyncService.navigate(filePath, target, open),
      prepareClose: (filePath) => wpsSyncService.prepareClose(filePath),
      notifyOpened: (filePath) => wpsSyncService.notifyOpened(filePath),
      notifyWritten: (filePath) => wpsSyncService.notifyWritten(filePath)
    })
    shutdownCoordinator.register({
      name: 'wps-sync',
      dispose: async () => {
        setOfficeFileWriteListener(undefined)
        await wpsSyncService.stop()
      }
    })
    await wpsSyncService.start().catch((error) => {
      console.warn(
        '[WPS-SYNC] start skipped:',
        error instanceof Error ? error.message : String(error)
      )
    })
    if (lifecycle.signal.aborted) return
    telemetryService.track('app_started')
    appUpdateService.checkForUpdatesOnLaunch()

    vectorModelDownloadService
      .initialize()
      .catch((err) => console.error('Failed to initialize VectorModelDownloadService:', err))
  }).catch((error) => {
    console.error('[STARTUP] initialization failed', error)
    startup.fail(error instanceof Error ? error : new Error(String(error)))
  })
}
