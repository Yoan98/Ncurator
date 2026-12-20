import type { TerminalToolContext } from '../../../types'
import type { WorkspaceCapabilityBuildInput } from '../types'
import type { TerminalSessionManager } from './TerminalSessionManager'
import type { TerminalRiskReason } from './policy/types'

export type TerminalCommandSegment = {
  text: string
  tokens: string[]
}

export type TerminalCapabilityToolsInput = Omit<
  WorkspaceCapabilityBuildInput<TerminalToolContext>,
  'workspaceRootPath'
> & {
  defaultDirectory?: string
  workspaceId: string
  sessionManager: TerminalSessionManager
}

export type TerminalCapabilityToolsRuntimeState = {
  stepIndex: number
}

export type TerminalExecutionPolicy = 'auto_allow' | 'approval_required'

export type TerminalRiskPolicyResult = {
  executionPolicy: TerminalExecutionPolicy
  decision: TerminalExecutionPolicy
  matchedRuleId?: string
  reasonCode: TerminalRiskReason | 'none'
  reasons: TerminalRiskReason[]
  reason: string
}
