import type { TerminalCommandSegment, TerminalExecutionPolicy } from '../types'

export type TerminalRiskReason =
  | 'destructive_command'
  | 'dangerous_argument'
  | 'file_write'
  | 'shell_redirection'
  | 'inline_code_execution'
  | 'nested_shell_execution'
  | 'privilege_or_process_control'
  | 'parse_uncertain'

export type DangerousCommandRule = {
  id: string
  reasonCode: TerminalRiskReason
  description: string
  matches: (segment: TerminalCommandSegment) => boolean
}

export type TerminalRiskAnalysis = {
  decision: TerminalExecutionPolicy
  matchedRuleIds: string[]
  reasons: TerminalRiskReason[]
  reasonCode: TerminalRiskReason | 'none'
  reason: string
}
