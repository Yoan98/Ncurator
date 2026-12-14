import { Menu, safeStorage, type BrowserWindow, type WebContents } from 'electron'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getUserDataPath } from '../../utils/paths'
import { mainText } from '../app/i18n'

type Entry = { origin: string; username: string; password: string }
const vaultFile = () => path.join(getUserDataPath(), 'browser-passwords.enc')
function available() {
  return (
    safeStorage.isEncryptionAvailable() &&
    !(process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
  )
}
async function readVault(): Promise<Entry[]> {
  const data = await fs.readFile(vaultFile()).catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null
    throw error
  })
  return data && available() ? JSON.parse(safeStorage.decryptString(data)) : []
}

export async function clearBrowserPasswords() {
  await fs.rm(vaultFile(), { force: true })
}

// Native, explicit user choice. Never expose the vault to renderer code or tools.
export function bindPasswordMenu(owner: BrowserWindow, contents: WebContents) {
  contents.on('context-menu', (_event, params) => {
    if (
      !params.isEditable ||
      params.frame !== contents.mainFrame ||
      !params.pageURL.startsWith('https://')
    )
      return
    const origin = new URL(params.pageURL).origin
    const focused = async () =>
      !contents.isDestroyed() &&
      new URL(contents.getURL()).origin === origin &&
      (await contents.executeJavaScriptInIsolatedWorld(1001, [
        {
          code: "document.activeElement instanceof HTMLInputElement && document.activeElement.type==='password'"
        }
      ])) === true
    const open = async () => {
      if (!(await focused())) return
      const candidates = (await readVault()).filter((item) => item.origin === origin)
      if (!candidates.length || !(await focused())) return
      const menu = Menu.buildFromTemplate([
        { label: origin, enabled: false },
        ...candidates.map((item) => ({
          label: mainText('fillPassword') + ' ' + item.username.replace(/[\r\n]/g, ' '),
          click: () => {
            void focused()
              .then((ok) => {
                if (ok && !contents.isDestroyed() && new URL(contents.getURL()).origin === origin)
                  return contents.insertText(item.password)
                return undefined
              })
              .catch(() => undefined)
          }
        }))
      ])
      menu.popup({ window: owner })
    }
    void open().catch(() => undefined)
  })
}
