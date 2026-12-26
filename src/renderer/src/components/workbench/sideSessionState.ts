import { useSyncExternalStore, type SetStateAction } from 'react'
import type { PartnerUiStateV1 } from '../../../../shared/types'
import type { SideDraft } from './SideChatPane'

// Survives React route changes (e.g. model settings). Never serialized to partner UI storage.
export const temporaryPanels = new Map<string, PartnerUiStateV1['panel']>()
type Drafts = Record<string, SideDraft>
let snapshot: Drafts = {}
const listeners = new Set<() => void>()
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
const get = () => snapshot
const update = (action: SetStateAction<Drafts>) => {
  const next = typeof action === 'function' ? action(snapshot) : action
  if (next === snapshot) return
  snapshot = next
  listeners.forEach((fn) => fn())
}
export function useSideDrafts() {
  return [useSyncExternalStore(subscribe, get), update] as const
}
