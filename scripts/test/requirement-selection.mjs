import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// The checked declarations are immutable for the lifetime of one CLI invocation.
let links
const readLinks = () =>
  (links ??= execFileSync(
    process.execPath,
    [fileURLToPath(new URL('./validate-test-architecture.mjs', import.meta.url)), '--links'],
    { encoding: 'utf8' }
  )
    .split(/\r?\n/u)
    .map((line) => line.trim().split(' '))
    .filter((parts) => parts.length >= 2 && parts[0] && !parts[0].startsWith('[') && parts[1]))

// Requirements and evaluations expand from the same checked declarations used by every runner.
// Cases marked consent require --consent before they may run.
export function casesForRequirements(ids) {
  return expand(ids, false)
}

export function casesForEvaluations(ids) {
  return expand(ids, true)
}

export function assertProductCases(ids) {
  if (!ids.length) return
  const products = new Set(
    readLinks()
      .filter(([, owner]) => !owner.startsWith('EV-'))
      .map(([id]) => id)
  )
  const invalid = ids.filter((id) => !products.has(id))
  if (invalid.length) throw new Error('发布 --case 只接受产品 E2E 场景 ' + invalid.join(', '))
}

function expand(ids, evaluation) {
  const requested = new Set(ids)
  const cases = new Set()
  const missing = new Set(requested)
  if (requested.size) {
    for (const [caseId, owner] of readLinks()) {
      if (owner.startsWith('EV-') !== evaluation || !requested.has(owner)) continue
      cases.add(caseId)
      missing.delete(owner)
    }
  }
  if (missing.size)
    throw new Error(
      '未知或没有用例的' + (evaluation ? '评估编号 ' : '需求 ') + [...missing].join(', ')
    )
  return [...cases].sort()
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
