// The native popup includes transparent space for its shadow. Its x/y IPC
// coordinates refer to the top-left of that window in renderer CSS pixels.
export const BROWSER_MENU_INSET = 8
export const BROWSER_MENU_WIDTH = 242 + 2 * BROWSER_MENU_INSET

export type BrowserCommand = 'find' | 'clear'
export type BrowserFindRequest = { tabId: string; query: string; direction?: 'next' | 'previous' }
export type BrowserFindResult = { tabId: string; requestId: number; current: number; total: number }
