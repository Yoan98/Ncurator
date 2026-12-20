export const PARTNER_MEMORY_LIMITS = { partner: 6000, global: 2000 } as const
export type MemoryScope = keyof typeof PARTNER_MEMORY_LIMITS

interface MemoryText {
  confirmed: string
  revision: number
}

export interface PartnerMemory extends MemoryText {
  draft: string | null
}

export interface PartnerMemorySnapshot {
  partnerId: string
  enabled: boolean
  partner: PartnerMemory
  global: MemoryText
}

export type PartnerMemoryUpdateRequest = {
  partnerId: string
  revision: number
} & (
  | { scope: MemoryScope; action: 'write'; content: string }
  | { scope: 'partner'; action: 'accept' | 'reject' }
)

export interface PartnerMemoryUpdateResult {
  status: 'saved' | 'conflict'
  snapshot: PartnerMemorySnapshot
}
