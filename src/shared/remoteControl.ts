import type { PartnerUiStateV1, PartnerRunSnapshot } from './types'

export const REMOTE_COMMAND = 'remote-control'
export const REMOTE_PROCESS = 'remote-process'
export type RemoteStep = {
  id: string
  state: string
  title: string
  glyph?: string
  detail?: string
  at?: number
  shimmer?: boolean
  retry?: boolean
  rows?: {
    child?: boolean
    id: string
    title: string
    glyph: string
    state: string
    detail?: string
  }[]
  kind?: 'text' | 'activity' | 'status'
}
export type ProcessSnapshot = Pick<PartnerRunSnapshot, 'messageLogRecords'> & {
  run: Pick<
    PartnerRunSnapshot['run'],
    | 'id'
    | 'assistantMessageId'
    | 'status'
    | 'pendingApproval'
    | 'partialAnswerRole'
    | 'partialAnswer'
  >
}
export const REMOTE_SELECTION = 'remote-selection'
export type RemoteCommand =
  | { action: 'status' | 'enable' | 'disable' | 'retry' }
  | { action: 'allow' | 'deny' | 'revoke'; peer: string }
export type RemoteDevice = { peer: string; label: string; at: number; lastUsedAt?: number }
export type RemoteStatus = {
  id?: string
  unsaved: boolean
  enabled: boolean
  online: boolean
  label: string
  peers: RemoteDevice[]
  pending: RemoteDevice[]
}
export type RemoteSelection = Pick<
  PartnerUiStateV1['composer'],
  'modelSelection' | 'aiPreference' | 'executionPermission'
> & {
  partnerId: string
}
