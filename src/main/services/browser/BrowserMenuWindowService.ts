import { BROWSER_MENU_INSET, BROWSER_MENU_WIDTH } from '../../../shared/browserActions'
import { browserMenuBounds } from './browserMenuBounds'
import { mainText } from '../app/i18n'
import { getAppRuntime } from '../app/AppRuntime'
import { BrowserWindow, screen } from 'electron'
import type { BrowserTabState } from '../../../shared/types'
import type { AppErrorLogService } from '../logging/AppErrorLogService'
import { getResolvedAppTheme } from '../app/AppearanceService'
import { OVERLAY_PALETTE } from '../app/OverlayPalette'
import type { AppResolvedTheme } from '../../../shared/appPreferences'

type BrowserMenuActions = {
  command: (action: import('../../../shared/browserActions').BrowserCommand) => void
  zoomIn: () => BrowserTabState
  zoomOut: () => BrowserTabState
  zoomReset: () => BrowserTabState
}

type BrowserMenuOpenOptions = {
  x: number
  y: number
  state: BrowserTabState
  actions: BrowserMenuActions
}

const MIN_ZOOM_PERCENT = 50
const MAX_ZOOM_PERCENT = 200
// Keep the entry hidden until at least one direct import is verified.
const SHOW_BROWSER_IMPORT = false

const renderMenuHtml = (state: BrowserTabState, theme: AppResolvedTheme): string => {
  const c = OVERLAY_PALETTE[theme]
  return `<!doctype html>
<html lang="${getAppRuntime().locale}">
  <head>
    <meta charset="UTF-8" />
    <meta
      http-equiv="Content-Security-Policy"
      content="default-src 'none'; style-src 'unsafe-inline'; navigate-to ncurator-browser-menu:"
    />
    <style>
      * { box-sizing: border-box; }
      html, body { width: 100%; height: 100%; margin: 0; overflow: hidden; background: transparent; }
      body {
        padding: ${BROWSER_MENU_INSET}px;
        color: ${c.text};
        font: 13px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
      }
      .menu {
        width: 100%;
        height: 100%;
        overflow: hidden;
        border: 1px solid ${c.line};
        border-radius: 10px;
        padding: 6px;
        box-shadow: 0 3px 8px #0000000d;
        background: ${c.page};
      }
      a { color: inherit; text-decoration: none; }
      a:hover { background: ${c.surfaceHover}; }
      a:focus-visible { outline-offset: -2px; }
      .action { display: flex; align-items: center; height: 32px; border-radius: 6px; padding: 0 10px; }
      .zoom-row {
        border-block: 1px solid ${c.line};
        height: 42px;
        margin: 4px 6px;
        padding: 0 2px 0 4px;
        display: flex;
        align-items: center;
      }
      .label { flex: 1; }
      .controls { height: 26px; display: flex; overflow: hidden; border-radius: 6px; background: ${c.surface}; }
      .control { display: grid; place-items: center; width: 28px; font-size: 16px; user-select: none; }
      .control[data-disabled="true"] { color: ${c.textFaint}; pointer-events: none; }
      .percent { width: 50px; border-inline: 1px solid ${c.lineStrong}; font-variant-numeric: tabular-nums; font-size: 12px; }
      #zoom-reset { margin-left: 4px; width: 24px; height: 26px; border-radius: 6px; }
    </style>
  </head>
  <body>
    <div class="menu" role="menu" aria-label="${mainText('browserActions')}">
      <a class="action" href="ncurator-browser-menu://find" target="_blank">${mainText('findOnPage')}</a>
      <div class="zoom-row">
        <span class="label">${mainText('pageZoom')}</span>
        <div class="controls" data-testid="workbench-browser-zoom-controls">
          <a
            id="zoom-out"
            class="control"
            href="ncurator-browser-menu://zoom-out"
            target="_blank"
            aria-label="${mainText('zoomOut')}"
            data-disabled="${state.zoomPercent <= MIN_ZOOM_PERCENT}"
          >−</a>
          <span id="zoom-percent" class="control percent">${state.zoomPercent}%</span>
          <a
            id="zoom-in"
            class="control"
            href="ncurator-browser-menu://zoom-in"
            target="_blank"
            aria-label="${mainText('zoomIn')}"
            data-disabled="${state.zoomPercent >= MAX_ZOOM_PERCENT}"
          >+</a>
        </div>
        <a id="zoom-reset" class="control" href="ncurator-browser-menu://zoom-reset" target="_blank"
          aria-label="${mainText('resetZoom')}" data-disabled="${state.zoomPercent === 100}">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M21 12a9 9 0 1 1-2.64-6.36L21 8M21 3v5h-5"/>
          </svg>
        </a>
      </div>
      ${SHOW_BROWSER_IMPORT ? `<a class="action" href="ncurator-browser-menu://import" target="_blank">${mainText('importBrowserData')}</a>` : ''}
      <a class="action" href="ncurator-browser-menu://clear" target="_blank">${mainText('clearBrowser')}</a>
    </div>
  </body>
</html>`
}

export class BrowserMenuWindowService {
  private menuWindow: BrowserWindow | null = null
  private closeResolver: (() => void) | null = null

  public constructor(
    private readonly mainWindow: BrowserWindow,
    private readonly errorLogService?: AppErrorLogService
  ) {
    this.mainWindow.on('move', this.close)
    this.mainWindow.on('resize', this.close)
    this.mainWindow.on('closed', this.close)
  }

  public async open(options: BrowserMenuOpenOptions): Promise<void> {
    const menuWindow = this.createWindow(options.x, options.y)
    if (!menuWindow) return

    const updateZoom = (state: BrowserTabState): void => {
      if (menuWindow.isDestroyed()) return
      const script = `(() => {
        const percent = ${JSON.stringify(`${state.zoomPercent}%`)};
        document.getElementById('zoom-percent').textContent = percent;
        document.getElementById('zoom-reset').dataset.disabled = String(${state.zoomPercent === 100});
        document.getElementById('zoom-out').dataset.disabled = String(${state.zoomPercent <= MIN_ZOOM_PERCENT});
        document.getElementById('zoom-in').dataset.disabled = String(${state.zoomPercent >= MAX_ZOOM_PERCENT});
      })()`
      void menuWindow.webContents.executeJavaScript(script).catch(() => undefined)
    }

    menuWindow.webContents.setWindowOpenHandler(({ url }) => {
      const parsed = new URL(url)
      if (parsed.protocol !== 'ncurator-browser-menu:') return { action: 'deny' }
      const action = parsed.hostname
      if (action === 'find' || action === 'clear' || (SHOW_BROWSER_IMPORT && action === 'import')) {
        setImmediate(() => {
          this.close()
          options.actions.command(action)
        })
      }
      if (action === 'zoom-out') updateZoom(options.actions.zoomOut())
      if (action === 'zoom-reset') updateZoom(options.actions.zoomReset())
      if (action === 'zoom-in') updateZoom(options.actions.zoomIn())
      return { action: 'deny' }
    })
    await this.present(menuWindow, renderMenuHtml(options.state, getResolvedAppTheme()))
  }

  private createWindow(offsetX: number, offsetY: number): BrowserWindow | null {
    this.close()
    if (this.mainWindow.isDestroyed()) return null
    const parent = this.mainWindow.getContentBounds()
    const zoomFactor = this.mainWindow.webContents.getZoomFactor()
    const anchor = {
      x: parent.x + Math.round((offsetX + BROWSER_MENU_WIDTH - BROWSER_MENU_INSET) * zoomFactor),
      y: parent.y + Math.round((offsetY + BROWSER_MENU_INSET) * zoomFactor)
    }
    const display = screen.getDisplayNearestPoint(anchor)
    const bounds = browserMenuBounds(
      parent,
      display.workArea,
      offsetX,
      offsetY,
      zoomFactor,
      SHOW_BROWSER_IMPORT
    )
    const menuWindow = new BrowserWindow({
      parent: this.mainWindow,
      ...bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      roundedCorners: true,
      webPreferences: {
        zoomFactor,
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true
      }
    })
    // At fractional Windows display scales, initial sizing can add several
    // pixels to a frameless window. Apply the intended bounds before showing it.
    if (process.platform === 'win32') menuWindow.setBounds(bounds)
    this.menuWindow = menuWindow
    // Chromium may restore a previous data: page zoom during navigation.
    menuWindow.webContents.once('dom-ready', () => {
      if (!menuWindow.isDestroyed()) menuWindow.webContents.setZoomFactor(zoomFactor)
    })
    menuWindow.webContents.once('render-process-gone', (_event, details) => {
      this.errorLogService?.write({
        module: 'embedded-browser-menu',
        error: 'Browser menu renderer exited',
        context: {
          event: 'render-process-gone',
          reason: details.reason,
          exitCode: details.exitCode
        }
      })
    })
    return menuWindow
  }

  private async present(menuWindow: BrowserWindow, html: string): Promise<void> {
    const closed = new Promise<void>((resolve) => {
      this.closeResolver = resolve
    })
    let loadTimer: ReturnType<typeof setTimeout> | undefined
    menuWindow.webContents.on('before-input-event', (_event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape') this.close()
    })
    menuWindow.once('closed', () => {
      if (this.menuWindow === menuWindow) this.menuWindow = null
      const resolve = this.closeResolver
      this.closeResolver = null
      resolve?.()
    })
    menuWindow.once('ready-to-show', () => {
      if (this.menuWindow !== menuWindow || menuWindow.isDestroyed()) return
      menuWindow.show()
      menuWindow.focus()
      // 内置 WebContentsView 可能在菜单获得焦点后立刻抢回焦点；延迟并复核 isFocused，
      // 避免加号 / 三点菜单刚打开就被误关（表现为“点击没反应”）。
      setTimeout(() => {
        if (this.menuWindow !== menuWindow || menuWindow.isDestroyed()) return
        menuWindow.on('blur', () => {
          setTimeout(() => {
            if (this.menuWindow !== menuWindow || menuWindow.isDestroyed()) return
            if (menuWindow.isFocused()) return
            this.close()
          }, 50)
        })
      }, 150)
    })
    try {
      await Promise.race([
        menuWindow.loadURL(`data:text/html;charset=UTF-8,${encodeURIComponent(html)}`),
        new Promise<never>((_resolve, reject) => {
          loadTimer = setTimeout(() => reject(new Error('浏览器菜单加载超时')), 3_000)
        })
      ])
    } catch (error) {
      this.errorLogService?.write({
        module: 'embedded-browser-menu',
        error: 'Browser menu failed to load',
        context: { event: 'menu-load-failed' }
      })
      this.close()
      throw error
    } finally {
      clearTimeout(loadTimer)
    }
    await closed
  }

  public close = (): void => {
    const menuWindow = this.menuWindow
    const resolve = this.closeResolver
    this.menuWindow = null
    this.closeResolver = null
    if (!menuWindow || menuWindow.isDestroyed()) {
      resolve?.()
      return
    }
    menuWindow.destroy()
    resolve?.()
  }

  public dispose(): void {
    this.close()
    if (!this.mainWindow.isDestroyed()) {
      this.mainWindow.removeListener('move', this.close)
      this.mainWindow.removeListener('resize', this.close)
      this.mainWindow.removeListener('closed', this.close)
    }
  }
}
