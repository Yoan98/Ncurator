import { REMOTE_COMMAND, type RemoteCommand } from '../../shared/remoteControl'
import type { RemoteHost } from '../services/remote/RemoteHost'
import { ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import { randomUUID } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { join } from 'node:path'
import {
  DESKTOP_ACCOUNT_CHANGED, DESKTOP_ACCOUNT_COMMAND, type DesktopAccountSnapshot
} from '../../shared/desktopAccount'
import { getAppRuntime } from '../services/app/AppRuntime'
import { MANAGED_MODELS_GET, type ImagePriceRange, type ManagedModelsResult } from '../../shared/managedModels'
import { createDomesticDesktopAccount, readImagePriceRange, readManagedModels, type DesktopAccount } from '../services/officialApi/desktopAccount'
import { listenForDesktopCallback, type DesktopCallbackListener } from '../services/officialApi/desktopLoopback'
import type { ChatRunService } from '../services/ai/ChatRunService'
import type { ConfirmDialogWindowService } from '../services/ConfirmDialogWindowService'
import { mainText } from '../services/app/i18n'

export function desktopProtocolLink(args: string[]) {
  const links = args.filter(value => /^ncurator:/i.test(value))
  if (links.length !== 1) return undefined
  const [link] = links
  return link === 'ncurator://open' || (link.startsWith('ncurator://auth/callback?') && link.length <= 512)
    ? link : undefined
}

export function registerDesktopAccount(
  currentWindow: () => BrowserWindow | undefined,
  rendererUrl: string | undefined,
  runs: Pick<ChatRunService, 'hasManagedSessionWork' | 'stopManagedSession'>,
  dialogs: ConfirmDialogWindowService,
  onDevelopmentLogin?: () => void,
  remote?: RemoteHost
) {
  const entry = new URL(rendererUrl || pathToFileURL(join(__dirname, '../renderer/index.html')).href)
  const developmentCallback: DesktopCallbackListener | undefined = onDevelopmentLogin
    ? accept => listenForDesktopCallback(accept, getAppRuntime().locale, onDevelopmentLogin)
    : undefined
  function isAccountPage(value: string) {
    try {
      const url = new URL(value)
      return url.protocol === entry.protocol && url.host === entry.host && url.pathname === entry.pathname
    } catch { return false }
  }
  let account: DesktopAccount | undefined
  let logoutRequest: { session: AbortSignal; promise: Promise<void> } | undefined

  async function logout(account: DesktopAccount, session: AbortSignal, window: BrowserWindow) {
    if (runs.hasManagedSessionWork(session)) {
      const dialogId = 'desktop-account-logout-' + randomUUID()
      const close = () => dialogs.close(window, dialogId)
      session.addEventListener('abort', close, { once: true })
      try {
        const response = await dialogs.show(window, {
          dialogId,
          title: mainText('desktopAccountLogout'),
          message: mainText('desktopAccountStopRuns'),
          confirmText: mainText('desktopAccountLogout'),
          cancelText: mainText('cancel'),
          danger: true
        })
        if (!response.success) throw new Error(response.error)
        if (response.action !== 'confirm' || session.aborted || window.isDestroyed()) return
      } finally {
        session.removeEventListener('abort', close)
        close()
      }
    }
    await account.logout().catch(() => {})
  }

  function requireAccountPage(event: IpcMainInvokeEvent) {
    const window = currentWindow()
    if (window?.webContents !== event.sender || event.senderFrame !== event.sender.mainFrame) {
      throw new Error('desktop_account_forbidden')
    }
    if (!isAccountPage(event.senderFrame.url)) throw new Error('desktop_account_forbidden')
    return window
  }
  ipcMain.handle(REMOTE_COMMAND, (event, command: RemoteCommand) => {
    requireAccountPage(event)
    if (!remote || getAppRuntime().distribution !== 'domestic' || account?.getSnapshot().status !== 'signed_in')
      throw new Error('desktop_account_forbidden')
    remote.bind(account)
    return remote.command(command)
  })
  ipcMain.handle(MANAGED_MODELS_GET, async (event, type?: 'image'): Promise<ManagedModelsResult | ImagePriceRange | null> => {
    requireAccountPage(event)
    if (type === 'image') return account ? readImagePriceRange(account) : null
    if (getAppRuntime().distribution !== 'domestic' || !account) return { status: 'signed_out' }
    return readManagedModels(account)
  })
  ipcMain.handle(DESKTOP_ACCOUNT_COMMAND, async (event, command: string): Promise<DesktopAccountSnapshot> => {
    const window = requireAccountPage(event)
    if (getAppRuntime().distribution !== 'domestic') return { status: 'unsupported' }
    if (!['restore', 'begin', 'cancel', 'logout', 'profile', 'wallet', 'refresh-wallet'].includes(command)) throw new Error('desktop_account_invalid_command')
    try {
      account ??= createDomesticDesktopAccount(snapshot => {
        if (account) remote?.bind(account)
        const contents = currentWindow()?.webContents
        if (!contents || contents.isDestroyed()) return
        const frame = contents.mainFrame
        if (isAccountPage(frame.url)) frame.send(DESKTOP_ACCOUNT_CHANGED, snapshot)
      }, session => { void runs.stopManagedSession(session) }, developmentCallback)
    } catch {
      return { status: 'storage_unavailable' }
    }
    if (command === 'restore') return account.restore()
    if (command === 'profile') return account.readProfile()
    if (command === 'wallet' || command === 'refresh-wallet') return account.readWallet(command === 'refresh-wallet')
    if (command === 'cancel') void account.cancel()
    if (command === 'begin') {
      const snapshot = account.getSnapshot()
      const { status } = snapshot
      if (status === 'unavailable' && snapshot.userNo) return account.restore()
      if (status === 'authorizing') await account.reopenBrowser()
      else if (status !== 'signed_in' && status !== 'restoring' && status !== 'logout_incomplete') await account.begin().catch(() => {})
    }
    if (command === 'logout') {
      const session = account.getSessionSignal()
      if (logoutRequest?.session !== session && account.getSnapshot().status !== 'signed_out') {
        const promise = logout(account, session, window).finally(() => {
          if (logoutRequest?.promise === promise) logoutRequest = undefined
        })
        logoutRequest = { session, promise }
      }
      if (logoutRequest?.session === session) await logoutRequest.promise
    }
    return account.getSnapshot()
  })
  return (link: string) => {
    if (link === 'ncurator://open') return
    void account?.acceptCallback(link).catch(() => {})
  }
}
