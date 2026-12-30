import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const readLinks = () =>
  execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./validate-test-architecture.mjs', import.meta.url)), '--links'],
    { encoding: 'utf8' }
  )
    .split(/\r?\n/u)
    .map((line) => line.trim().split(' '))
    .filter((parts) => parts.length >= 2 && parts[0] && parts[1])

// Requirements and evaluations expand from the same checked declarations used by every runner.
// Cases marked consent require --consent before they may run.
export function casesForRequirements(ids) {
  const requested = new Set(ids)
  const cases = new Set()
  const consent = new Set()
  const missing = new Set(requested)
  for (const [caseId, owner, flag] of readLinks()) {
    if (owner.startsWith('EV-') || !requested.has(owner)) continue
    cases.add(caseId)
    if (flag === 'consent') consent.add(caseId)
    missing.delete(owner)
  }
  if (missing.size) throw new Error('未知或没有用例的需求 ' + [...missing].join(', '))
  return { cases: [...cases].sort(), consent: [...consent].sort() }
}

export function casesForEvaluations(ids) {
  const requested = new Set(ids)
  const cases = new Set()
  const consent = new Set()
  const missing = new Set(requested)
  for (const [caseId, owner, flag] of readLinks()) {
    if (!owner.startsWith('EV-') || !requested.has(owner)) continue
    cases.add(caseId)
    if (flag === 'consent') consent.add(caseId)
    missing.delete(owner)
  }
  if (missing.size) throw new Error('未知或没有用例的评估编号 ' + [...missing].join(', '))
  return { cases: [...cases].sort(), consent: [...consent].sort() }
}

// Registered Tool/Engine evaluation ids: source-level release regression scope.
export function releaseEvaluationIds() {
  const ids = new Set()
  for (const [, owner] of readLinks()) {
    if (/^EV-AI-(?:TOOL|ENGINE)-\d{3}$/u.test(owner)) ids.add(owner)
  }
  return [...ids].sort()
}

// Cases declared requiresConsent in code: must be selected with an explicit --consent.
export function consentCaseIds() {
  const ids = new Set()
  for (const [caseId, , flag] of readLinks()) {
    if (flag === 'consent') ids.add(caseId)
  }
  return [...ids]
}
