import path from 'node:path'
import type { AiRuntimePlatform } from '../../../types'
import { getAiRuntimePlatform } from '../../../utils/platform'
import type { TerminalCommandSegment, TerminalRiskPolicyResult } from './types'
import { analyzeTerminalRiskPolicy } from './policy/riskPolicy'
import {
  parseTerminalCommandSegments as parsePolicyCommandSegments,
  parseTerminalCommandTokens as parsePolicyCommandTokens
} from './policy/shellSyntax'
export { isPathInsideRoot } from '../utils/pathBoundary'

const isWindowsPlatform = (platform?: AiRuntimePlatform): boolean =>
  (platform || getAiRuntimePlatform()) === 'windows'

export const parseTerminalCommandTokens = (
  command: string,
  options?: { windowsStyle?: boolean }
): string[] =>
  parsePolicyCommandTokens(command, {
    windowsStyle: options?.windowsStyle ?? isWindowsPlatform()
  })

export const parseTerminalCommandSegments = (
  command: string,
  options?: { windowsStyle?: boolean }
): TerminalCommandSegment[] =>
  parsePolicyCommandSegments(command, {
    windowsStyle: options?.windowsStyle ?? isWindowsPlatform()
  })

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
