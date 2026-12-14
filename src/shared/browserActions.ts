// The native popup includes transparent space for its shadow. Its x/y IPC
// coordinates refer to the top-left of that window in renderer CSS pixels.
export const BROWSER_MENU_INSET = 8
export const BROWSER_MENU_WIDTH = 242 + 2 * BROWSER_MENU_INSET

// A renderer hot reload can leave the wider, native import menu running.
const PREVIOUS_MENU_WIDTH = 286

export function browserMenuPosition(
  button: { right: number; bottom: number },
  previousMenu: boolean
): { x: number; y: number } {
  const width = previousMenu ? PREVIOUS_MENU_WIDTH : BROWSER_MENU_WIDTH
  return {
    x: Math.max(0, button.right - width + BROWSER_MENU_INSET),
    y: button.bottom + 4 - BROWSER_MENU_INSET
  }
}

export type BrowserCommand = 'find' | 'import' | 'clear'

// A stale or unknown command must never fall through to a destructive action.
export function browserMenuCommand(
  activeTabId: string | null,
  sourceId: string,
  command: string
): BrowserCommand | null {
  if (sourceId !== activeTabId) return null
  switch (command) {
    case 'find':
    case 'import':
    case 'clear':
      return command
    default:
      return null
  }
}

export type BrowserFindRequest = { tabId: string; query: string; direction?: 'next' | 'previous' }
export type BrowserFindResult = { tabId: string; requestId: number; current: number; total: number }
