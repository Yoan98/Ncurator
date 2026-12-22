import path from 'node:path'
import type { AiRuntimePlatform } from '../../../types'
import { getAiRuntimePlatform } from '../../../utils/platform'
import type { TerminalRiskPolicyResult } from './types'
import { analyzeTerminalRiskPolicy } from './policy/riskPolicy'
export { isPathInsideRoot } from '../utils/pathBoundary'

export const analyzeTerminalCommandPolicy = (
  command: string,
  platform: AiRuntimePlatform = getAiRuntimePlatform()
): TerminalRiskPolicyResult => {
  const analysis = analyzeTerminalRiskPolicy(command, platform)
  return {
    executionPolicy: analysis.decision,
    decision: analysis.decision,
    matchedRuleId: analysis.matchedRuleIds.join('|') || undefined,
    reasonCode: analysis.reasonCode,
    reasons: analysis.reasons,
    reason: analysis.reason
  }
}

export const resolveToolPath = (rawPath: string): string | null => {
  const raw = String(rawPath || '').trim()
  if (!raw || !path.isAbsolute(raw)) return null
  return path.resolve(raw)
}
