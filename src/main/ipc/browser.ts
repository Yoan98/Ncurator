import { ipcMain, type BrowserWindow } from 'electron'
import type { BrowserEmbedService } from '../services/browser/BrowserEmbedService'
import type {
  BrowserPanelBoundsRequest,
  BrowserPanelFollowRequest,
  BrowserPanelCaptureResponse,
  BrowserPanelHideRequest,
  BrowserPanelMenuRequest,
  BrowserPanelMutationResponse,
  BrowserPanelPresentationResponse,
  BrowserPanelShowRequest,
  BrowserPanelStateResponse,
  BrowserTabCreateRequest,
  BrowserTabCreateResponse,
  BrowserTabListRequest,
  BrowserTabListResponse,
  BrowserTabMutationRequest,
  BrowserTabNavigateRequest
} from '../../shared/types'

export function registerBrowserHandlers(
  browserEmbedService: BrowserEmbedService | undefined,
  currentWindow: () => BrowserWindow | undefined
) {
  ipcMain.handle(
    'browser-panel-set-bounds',
    async (_event, payload: BrowserPanelBoundsRequest): Promise<BrowserPanelMutationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        browserEmbedService.setBounds(
          String(payload?.tabId || ''),
          Number(payload?.presentationId || 0),
          {
            x: Number(payload?.x || 0),
            y: Number(payload?.y || 0),
            width: Number(payload?.width || 0),
            height: Number(payload?.height || 0)
          }
        )
        return { success: true }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.on('browser-panel-set-follow', (_event, payload: BrowserPanelFollowRequest) => {
    if (!browserEmbedService) return
    browserEmbedService.setFollowLayout({
      splitLeft: Number(payload?.splitLeft || 0),
      rightMargin: Number(payload?.rightMargin || 0),
      ratio: Number(payload?.ratio || 0),
      minWidth: Number(payload?.minWidth || 0),
      middleMin: Number(payload?.middleMin || 0),
      maxRatio: Number(payload?.maxRatio || 0)
    })
  })

  ipcMain.handle(
    'browser-tab-list',
    async (_event, payload: BrowserTabListRequest): Promise<BrowserTabListResponse> => {
      try {
        if (!browserEmbedService)
          return { success: false, tabs: [], error: 'browser service unavailable' }
        const ownerId = String(payload?.ownerId || '')
        return {
          success: true,
          tabs: browserEmbedService.listTabs(ownerId),
          ...(payload?.includeHistory ? { history: browserEmbedService.listHistory(ownerId) } : {})
        }
      } catch (e) {
        return { success: false, tabs: [], error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-tab-create',
    async (_event, payload: BrowserTabCreateRequest): Promise<BrowserTabCreateResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        return {
          success: true,
          state: await browserEmbedService.createTab(String(payload?.ownerId || ''))
        }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-tab-activate',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelStateResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        return {
          success: true,
          state: browserEmbedService.activateTab(String(payload?.tabId || ''))
        }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-tab-close',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelMutationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        await browserEmbedService.closeTab(String(payload?.tabId || ''))
        return { success: true }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-panel-show',
    async (
      _event,
      payload?: BrowserPanelShowRequest
    ): Promise<BrowserPanelPresentationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        const presentationId = browserEmbedService.show(String(payload?.tabId || ''))
        return { success: true, presentationId }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-panel-hide',
    async (_event, payload?: BrowserPanelHideRequest): Promise<BrowserPanelMutationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        browserEmbedService.hide(payload?.presentationId)
        return { success: true }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-panel-open-menu',
    async (_event, payload: BrowserPanelMenuRequest): Promise<BrowserPanelMutationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        await browserEmbedService.popupMenu(
          String(payload?.tabId || ''),
          Number(payload?.x || 0),
          Number(payload?.y || 0)
        )
        return { success: true }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-find',
    (_event, request: import('../../shared/browserActions').BrowserFindRequest) =>
      browserEmbedService?.find(request) ?? -1
  )
  ipcMain.handle('browser-clear-data', async (event) => {
    if (
      !browserEmbedService ||
      currentWindow()?.webContents !== event.sender ||
      event.senderFrame !== event.sender.mainFrame
    )
      throw new Error('browser unavailable')
    await browserEmbedService.clearData()
  })

  ipcMain.handle(
    'browser-panel-capture',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelCaptureResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        const dataUrl = await browserEmbedService.capture(String(payload?.tabId || ''))
        return { success: true, ...(dataUrl ? { dataUrl } : {}) }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-tab-navigate',
    async (_event, payload: BrowserTabNavigateRequest): Promise<BrowserPanelStateResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        await browserEmbedService.navigate(String(payload?.url || ''), String(payload?.tabId || ''))
        return { success: true, state: browserEmbedService.getState(String(payload?.tabId || '')) }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-tab-back',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelStateResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        return {
          success: true,
          state: await browserEmbedService.goBack(String(payload?.tabId || ''))
        }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-tab-forward',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelStateResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        return {
          success: true,
          state: await browserEmbedService.goForward(String(payload?.tabId || ''))
        }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-panel-reload',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelMutationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        browserEmbedService.reload(String(payload?.tabId || ''))
        return { success: true }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-panel-stop',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelMutationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        browserEmbedService.stop(String(payload?.tabId || ''))
        return { success: true }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-panel-open-external',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelMutationResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        browserEmbedService.openExternal(String(payload?.tabId || ''))
        return { success: true }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )

  ipcMain.handle(
    'browser-panel-state-get',
    async (_event, payload: BrowserTabMutationRequest): Promise<BrowserPanelStateResponse> => {
      try {
        if (!browserEmbedService) return { success: false, error: 'browser service unavailable' }
        return { success: true, state: browserEmbedService.getState(String(payload?.tabId || '')) }
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) }
      }
    }
  )
}
