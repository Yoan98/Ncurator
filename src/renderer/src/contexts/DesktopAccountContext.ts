import { createContext, useContext } from 'react'
import type { DesktopAccountCommand, DesktopAccountSnapshot } from '../../../shared/desktopAccount'
import type { ManagedModel } from '../../../shared/managedModels'

export const accountPages = {
  overview: '/account',
  invite: '/account/invite',
  recharge: '/account/recharge',
  billing: '/account/billing'
} as const
export type ManagedCatalog = {
  userNo: string
  models?: ManagedModel[]
  status: 'loading' | 'ready' | 'unavailable'
}
type AccountContext = {
  snapshot: DesktopAccountSnapshot
  run: (command: DesktopAccountCommand) => Promise<DesktopAccountSnapshot>
  openAccountPage: (page: keyof typeof accountPages) => Promise<void>
  managedCatalog?: ManagedCatalog
  loadManagedCatalog: () => Promise<boolean>
}
export const DesktopAccountContext = createContext<AccountContext>({
  snapshot: { status: 'unsupported' },
  run: async () => ({ status: 'unsupported' }),
  openAccountPage: async () => {
    throw new Error('desktop_account_unavailable')
  },
  loadManagedCatalog: async () => false
})

export const useDesktopAccount = () => useContext(DesktopAccountContext)
