import type { PartnerUiStateV1, PartnerRunSnapshot } from './types'

export const REMOTE_COMMAND = 'remote-control'
export const REMOTE_PROCESS = 'remote-process'
export type RemoteStep = {
  id: string
  state: string
  title: string
  glyph?: string
  detail?: string
  /** IPC only. Main resolves successful reads before sending the projection. */
  readCalls?: string[]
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
  | { action: 'status' | 'enable' | 'disable' }
  | { action: 'allow' | 'deny' | 'revoke'; peer: string }
export type RemoteDevice = { peer: string; label: string; at: number; lastUsedAt?: number }
export type RemoteStatus = {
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
