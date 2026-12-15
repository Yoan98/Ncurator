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
import { app, shell, BrowserWindow, ipcMain, screen, powerMonitor, powerSaveBlocker } from 'electron'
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
import { AppUpdateService } from './services/update/AppUpdateService'
import { APP_ID, APP_QUIT_CHANNEL, APP_STARTUP_GET_STATUS_CHANNEL } from '../shared/constants'
import type { AiLlmIoRecord, AppStartupStatus } from '../shared/types'
import { getModelsPath, syncUserDataPathFromElectron } from './utils/paths'
import { EmbeddingModelService } from './services/vector/EmbeddingModelService'
import { terminalSessionManager } from './services/ai/human/tools/terminal/TerminalSessionManager'
import { AppShutdownCoordinator } from './services/AppShutdownCoordinator'
import { SystemNotificationService } from './services/SystemNotificationService'
import { TelemetryService } from './services/telemetry/TelemetryService'
import { AppErrorLogService } from './services/logging/AppErrorLogService'
import { DatabaseVersionTooNewError, SqliteCore } from './services/storage/sqlite/SqliteCore'
import { WpsSyncService } from './services/wps/WpsSyncService'
import { setOfficeFileWriteListener } from './services/wps/officeFileWriteNotify'

registerPreviewScheme()

if (!app.isPackaged) {
  loadRootEnvOnce()
  configureServiceEnvironment()
}

const developmentRendererUrl = is.dev ? process.env.ELECTRON_RENDERER_URL : undefined
const e2eUserDataPath = String(process.env.NCURATOR_USER_DATA_PATH || '').trim()
if (e2eUserDataPath) {
  app.setPath('userData', e2eUserDataPath)
} else {
  app.setPath(
    'userData',
    join(app.getPath('appData'), app.isPackaged ? 'ncurator' : usesLocalService() ? 'ncurator-local' : 'ncurator-dev')
  )
}
syncUserDataPathFromElectron()
// Window and splash are created before SQLite opens, so the appearance preference is restored here.
seedAppThemePreference(readStoredAppTheme())

const singleInstanceLock = process.env.NCURATOR_E2E_OBSERVER
  ? true
  : app.requestSingleInstanceLock()
const shutdownCoordinator = new AppShutdownCoordinator()
let appStartupStatus: AppStartupStatus = { mode: 'normal', ...getAppRuntime() }
let quitAfterShutdown = false
let shutdownRequested = false
let rendererFlushSequence = 0
let mainAppWindow: BrowserWindow | undefined
let deliverDesktopLink: ((link: string) => void) | undefined
let focusOnShow = false

function focusAppWindow() {
  if (!mainAppWindow) {
    focusOnShow = true
    return
  }
  if (mainAppWindow.isMinimized()) mainAppWindow.restore()
  mainAppWindow.show()
  mainAppWindow.focus()
}

const requestRendererWorkbenchFlush = async (window: BrowserWindow): Promise<void> => {
  if (window.isDestroyed() || window.webContents.isDestroyed()) return
  rendererFlushSequence += 1
  const requestId = `workbench-flush-${rendererFlushSequence}`
  await new Promise<void>((resolve) => {
    const finish = (): void => {
      ipcMain.removeListener('workbench-ui-flush-complete', handleComplete)
      clearTimeout(timeout)
      resolve()
    }
    const handleComplete = (_event: Electron.IpcMainEvent, completedRequestId: string): void => {
      if (completedRequestId === requestId) finish()
    }
    ipcMain.on('workbench-ui-flush-complete', handleComplete)
    const timeout = setTimeout(finish, 2_000)
    window.webContents.send('workbench-ui-flush-request', requestId)
  })
}

const prepareAppShutdown = async (): Promise<void> => {
  if (quitAfterShutdown) return
  shutdownRequested = true
  if (developmentRendererUrl) cancelDomesticDesktopAuthorization()
  if (appStartupStatus.mode === 'normal') {
    await Promise.all(BrowserWindow.getAllWindows().map(requestRendererWorkbenchFlush))
  }
  const failures = await shutdownCoordinator.shutdown()
  for (const failure of failures) {
    console.error(`[APP-SHUTDOWN] ${failure.name} failed:`, failure.error)
  }
  quitAfterShutdown = true
}

if (process.env.NCURATOR_E2E_OBSERVER) {
  ;(
    globalThis as typeof globalThis & {
      __NCURATOR_E2E_PREPARE_SHUTDOWN__?: () => Promise<void>
    }
  ).__NCURATOR_E2E_PREPARE_SHUTDOWN__ = prepareAppShutdown
}

app.on('before-quit', (event) => {
  if (quitAfterShutdown) return
  event.preventDefault()
  if (shutdownRequested) return
  void prepareAppShutdown().then(() => {
    app.quit()
  })
})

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

function createWindow(): BrowserWindow {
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
  mainAppWindow = mainWindow
  mainWindow.on('closed', () => {
    if (mainAppWindow === mainWindow) mainAppWindow = undefined
  })
  if (process.platform === 'darwin') {
    attachDarwinLiveResizeThrottle(mainWindow)
  }
  let closeAfterRendererFlush = false
  mainWindow.on('close', (event) => {
    if (
      appStartupStatus.mode === 'update_required' ||
      quitAfterShutdown ||
      shutdownRequested ||
      closeAfterRendererFlush
    )
      return
    event.preventDefault()
    void requestRendererWorkbenchFlush(mainWindow).finally(() => {
      closeAfterRendererFlush = true
      if (!mainWindow.isDestroyed()) mainWindow.close()
    })
  })

  mainWindow.on('ready-to-show', () => {
    if (focusOnShow || process.env.NCURATOR_E2E_WINDOW_MODE === 'visible') {
      focusOnShow = false
      mainWindow.show()
      mainWindow.focus()
      return
    }
    mainWindow.showInactive()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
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

  // HMR for renderer base on electron-vite cli.
  // Load the remote URL for development or the local html file for production.
  if (developmentRendererUrl) {
    mainWindow.loadURL(developmentRendererUrl)
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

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
      resyncPointerTracking(mainWindow, { ensureWindowFocus: false })
      mainWindow.webContents.send('window-pointer-resync', { reason: 'show' })
    }, 120)
  })

  globalShortcut.register('F12', () => {
    const wc = mainWindow.webContents

    if (wc.isDevToolsOpened()) {
      wc.closeDevTools()
    } else {
      wc.openDevTools({ mode: 'right' })
    }
  })

  return mainWindow
}

if (!singleInstanceLock) {
  app.quit()
} else {
  function showDesktopWindow() {
    if (shutdownRequested) return
    focusAppWindow()
    if (!mainAppWindow && deliverDesktopLink) createWindow()
  }

  function openDesktopLink(args: string[]) {
    if (shutdownRequested) return
    const link = desktopProtocolLink(args)
    if (link && getAppRuntime().distribution === 'domestic') {
      deliverDesktopLink?.(link)
      showDesktopWindow()
    }
  }

  app.on('open-url', (event, url) => {
    event.preventDefault()
    openDesktopLink([url])
  })
  app.on('second-instance', (_event, args) => {
    if (args.some(value => /^ncurator:/i.test(value))) openDesktopLink(args)
    else focusAppWindow()
  })

  // This method will be called when Electron has finished
  // initialization and is ready to create browser windows.
  // Some APIs can only be used after this event occurs.
  app.whenReady().then(async () => {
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
    // 渲染层会 await 这个 promise：业务 IPC 未注册前不跑启动加载，但窗口和启动画面可以先生出来。
    let resolveServicesReady = (): void => undefined
    const servicesReady = new Promise<void>((resolve) => {
      resolveServicesReady = resolve
    })

    initializeAppRuntime(app.getPreferredSystemLanguages())
    // The preference was seeded from disk before this point; resolve it once the OS is readable.
    applyAppearance()
    watchSystemAppearance()
    // Only the main window owns themed native chrome; auxiliary windows stay transparent.
    subscribeAppearance(() => {
      if (mainAppWindow) applyWindowChrome(mainAppWindow)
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

    // IPC test
    ipcMain.on('ping', () => console.log('pong'))

    // Initialize services
    const errorLogService = new AppErrorLogService({
      userDataPath: app.getPath('userData'),
      appVersion: app.getVersion()
    })
    process.on('uncaughtException', (error) => {
      errorLogService.write({
        module: 'main-process',
        error,
        context: { event: 'uncaughtException' }
      })
    })
    process.on('unhandledRejection', (reason) => {
      errorLogService.write({
        module: 'main-process',
        error: reason instanceof Error ? reason : 'Unhandled promise rejection',
        context: { event: 'unhandledRejection' }
      })
    })
    app.on('child-process-gone', (_event, details) => {
      if (details.reason === 'clean-exit') return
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
    const appUpdateService = new AppUpdateService({ shutdownApp: prepareAppShutdown })
    appUpdateService.initialize()
    ipcMain.handle(APP_STARTUP_GET_STATUS_CHANNEL, async () => {
      // 兜底：初始化途中抛错时不让渲染层永远等下去，超时后照常放行（业务 IPC 缺失会各自报错）。
      await Promise.race([
        servicesReady,
        new Promise<void>((resolve) => {
          setTimeout(resolve, 15000)
        })
      ])
      return { ...appStartupStatus, ...getAppRuntime() }
    })
    ipcMain.handle(APP_QUIT_CHANNEL, async () => {
      await prepareAppShutdown()
      app.quit()
    })
    const startupSqlite = new SqliteCore()
    try {
      startupSqlite.initialize()
      startupSqlite.close()
    } catch (error) {
      if (!(error instanceof DatabaseVersionTooNewError)) throw error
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
      resolveServicesReady()
      createWindow()
      markStartup('window created (update required)')
      appUpdateService.checkForUpdatesOnLaunch()
      app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0) createWindow()
      })
      return
    }

    // Register the media loader before the first renderer frame is created.
    const disposePreview = registerPreviewHandlers(() => mainAppWindow)
    shutdownCoordinator.register({ name: 'file-previews', dispose: disposePreview })
    const mainWindow = createWindow()
    markStartup('window created')
    mainWindow.once('ready-to-show', () => markStartup('window ready-to-show'))

    const ingestionService = IngestionService.getInstance()
    const embeddingRuntimeClient = new EmbeddingRuntimeClient({
      entryPath: fileURLToPath(new URL('./embeddingRuntimeProcess.js', import.meta.url)),
      modelsPath: getModelsPath(),
      modelName: DEFAULT_EMBEDDING_MODEL_NAME,
      errorLogService
    })
    const embeddingService = new EmbeddingService({
      executor: embeddingRuntimeClient,
      modelName: DEFAULT_EMBEDDING_MODEL_NAME
    })
    const storageService = StorageService.getInstance({ errorLogService })
    const modelService = ModelService.getInstance()
    const vectorModelDownloadService = VectorModelDownloadService.getInstance({
      modelService,
      embeddingService
    })

    console.log('Starting background initialization of services...')
    await storageService.initialize()
    markStartup('storage initialized')
    const appSettings = await storageService.appSettings.get()
    const taskDisplay = new TaskDisplaySleepBlocker(powerSaveBlocker)
    const stopDisplayWatch = watchTaskDisplaySleep(taskDisplay, powerMonitor)
    taskDisplay.update({ enabled: appSettings.keepScreenOnDuringTasks })
    initializeAppRuntime(app.getPreferredSystemLanguages(), appSettings)
    // SQLite is authoritative: carry the saved preference over the first-frame copy.
    seedAppThemePreference(appSettings.theme)
    applyAppearance()
    appStartupStatus = { mode: 'normal', ...getAppRuntime() }
    initializeAppMenu()
    embeddingRuntimeClient.setThreadBudget(resolveOrtThreadBudget(appSettings.knowledgeIndexSpeed))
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
    await embeddingModelService.initialize()
    markStartup('embedding model service initialized')

    ipcMain.handle('window-cursor-nudge', (event) => {
      const target = BrowserWindow.fromWebContents(event.sender)
      return { sent: target ? injectTrustedPointerMove(target) : false }
    })
    mainWindow.webContents.on('render-process-gone', (_event, details) => {
      errorLogService.write({
        module: 'renderer',
        error: `Renderer process exited: ${details.reason}`,
        context: { event: 'render-process-gone', exitCode: details.exitCode }
      })
    })
    const systemNotificationService = new SystemNotificationService({
      settingsStore: storageService.appSettings,
      getMainWindow: () => BrowserWindow.getAllWindows()[0] || null,
      createMainWindow: () => createWindow(),
      notificationIcon: icon
    })
    const cdpEndpointService = new CdpEndpointService()
    configureDrawingHost(cdpEndpointService)
    const browserEmbedService = new BrowserEmbedService(
      mainWindow,
      cdpEndpointService,
      storageService.browserTabs,
      errorLogService
    )
    if (process.env.NCURATOR_E2E_OBSERVER) {
      ;(
        globalThis as typeof globalThis & {
          __NCURATOR_E2E_BROWSER_USE_RUN__?: BrowserEmbedService['run']
        }
      ).__NCURATOR_E2E_BROWSER_USE_RUN__ = (input) => browserEmbedService.run(input)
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
      resolveCdpConnection: () => webCrawlerBrowserHost.getConnection()
    })

    let disposeBackgroundTasks: (() => Promise<void>) | undefined
    deliverDesktopLink = registerHandlers({
      currentWindow: () => mainAppWindow,
      taskDisplay,
      registerBackgroundShutdown: dispose => { disposeBackgroundTasks = dispose },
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
    resolveServicesReady()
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
    await wpsSyncService.start().catch((error) => {
      console.warn(
        '[WPS-SYNC] start skipped:',
        error instanceof Error ? error.message : String(error)
      )
    })
    telemetryService.track('app_started')
    appUpdateService.checkForUpdatesOnLaunch()

    shutdownCoordinator.register({
      name: 'wps-sync',
      dispose: async () => {
        setOfficeFileWriteListener(undefined)
        await wpsSyncService.stop()
      }
    })
    shutdownCoordinator.register({
      name: 'workspace-index-jobs',
      dispose: () => storageService.failInterruptedWorkspaceIndexJobs()
    })
    shutdownCoordinator.register({
      name: 'embedding-service',
      dispose: async () => {
        await embeddingModelService.close()
      }
    })
    shutdownCoordinator.register({
      name: 'web-crawler',
      dispose: async () => {
        await webCrawlerService.close()
        await webCrawlerBrowserHost.close()
      }
    })
    shutdownCoordinator.register({
      name: 'browser-embed-service',
      dispose: () => browserEmbedService.dispose()
    })
    shutdownCoordinator.register({
      name: 'cdp-endpoint',
      dispose: () => cdpEndpointService.dispose()
    })
    shutdownCoordinator.register({
      name: 'terminal-session-manager',
      dispose: () => terminalSessionManager.dispose()
    })
    shutdownCoordinator.register({ name: 'background-tasks', dispose: () => disposeBackgroundTasks?.() })
    shutdownCoordinator.register({
      name: 'telemetry',
      dispose: () => telemetryService.dispose()
    })
    shutdownCoordinator.register({
      name: 'workbench-renderer-state',
      dispose: () => requestRendererWorkbenchFlush(mainWindow)
    })
    shutdownCoordinator.register({ name: 'task-display-sleep', dispose: stopDisplayWatch })

    vectorModelDownloadService
      .initialize()
      .catch((err) => console.error('Failed to initialize VectorModelDownloadService:', err))

    app.on('activate', function () {
      // On macOS it's common to re-create a window in the app when the
      // dock icon is clicked and there are no other windows open.
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  }).catch((error) => {
    // 打一条明确的启动失败标记，再抛回去让全局 unhandledRejection 落到 app.log。
    console.error('[STARTUP] initialization failed', error)
    throw error
  })

  // Quit when all windows are closed, except on macOS. There, it's common
  // for applications and their menu bar to stay active until the user quits
  // explicitly with Cmd + Q.
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') {
      app.quit()
    }
  })
}

// In this file you can include the rest of your app's specific main process
// code. You can also put them in separate files and require them here.
