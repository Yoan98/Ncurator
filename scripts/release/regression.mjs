import {
  casesForRequirements,
  consentCaseIds,
  releaseEvaluationIds
} from '../test/requirement-selection.mjs'
import { checkTestSources } from './shared/test-source.mjs'
import { realpathSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolveBundleInstaller } from './artifact-bundle.mjs'
import { passedPackageTest } from '../test/e2e-results.mjs'

export const RELEASE_CACHE_CASES = ['prefix-cache-retain-live', 'subagent-prefix-cache-retain-live']
export const SOURCE_EVALS_RESULT_FILE = 'source-evals-result.json'

const VALUE_OPTIONS = new Set(['--tag', '--test-commit', '--prd', '--evals', '--case'])
const FLAG_OPTIONS = new Set([
  '--prepare-only',
  '--test-only',
  '--publish-only',
  '--consent',
  '--fresh-knowledge-cache'
])
const SELECTION_FLAGS = new Set([
  '--prd',
  '--evals',
  '--case',
  '--consent',
  '--fresh-knowledge-cache'
])

export const validateReleaseArgs = (args) => {
  if (args.includes('--test-commit') && !args.includes('--test-only'))
    throw new Error('--test-commit requires --test-only')
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (VALUE_OPTIONS.has(argument)) {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) throw new Error(`${argument} requires a value`)
      index += 1
      continue
    }
    if (FLAG_OPTIONS.has(argument)) continue
    throw new Error(`unknown argument: ${argument}`)
  }
}

const valuesFor = (args, name) => {
  const values = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== name) continue
    const value = args[index + 1]
    if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
    values.push(value)
    index += 1
  }
  return values
}

// Release regression scope is always defined by the affected requirements, evaluations or
// explicit cases. There is no full-run fallback. The two cache gates always run on the
// candidate; a bare `release test` runs only those gates.
export const readRegressionSelection = (args) => {
  validateReleaseArgs(args)
  const prds = [...new Set(valuesFor(args, '--prd'))]
  const evaluations = [...new Set(valuesFor(args, '--evals'))]
  const explicitCases = [...new Set(valuesFor(args, '--case'))]
  const consent = args.includes('--consent')
  const freshKnowledgeCache = args.includes('--fresh-knowledge-cache')

  const e2eCases = new Set(explicitCases)
  const consentCases = new Set()
  for (const id of prds) {
    const expansion = casesForRequirements([id])
    for (const caseId of expansion.cases) e2eCases.add(caseId)
    for (const caseId of expansion.consent) consentCases.add(caseId)
  }
  for (const id of evaluations) {
    if (!releaseEvaluationIds().includes(id))
      throw new Error(`--evals ${id} is not a registered Tool or Engine evaluation`)
  }
  const consentRequired = [...consentCases]
  if (consentRequired.length > 0 && !consent) {
    throw new Error(`以下场景需要显式授权，请确认后加 --consent：${consentRequired.join(', ')}`)
  }
  // Explicit cases that require consent must be checked by the shared declaration too.
  if (explicitCases.length > 0 && !consent) {
    const blocked = consentCaseIds().filter((id) => explicitCases.includes(id))
    if (blocked.length > 0) {
      throw new Error(`以下场景需要显式授权，请确认后加 --consent：${blocked.join(', ')}`)
    }
  }

  const selected = prds.length > 0 || evaluations.length > 0 || explicitCases.length > 0
  const workflowArgs = []
  for (const caseId of [...RELEASE_CACHE_CASES, ...e2eCases]) {
    workflowArgs.push('--case', caseId)
  }
  for (const id of evaluations) workflowArgs.push('--evals', id)
  if (consent) workflowArgs.push('--consent')
  if (freshKnowledgeCache) workflowArgs.push('--fresh-knowledge-cache')

  return {
    workflowArgs,
    state: {
      mode: selected ? 'selected' : 'gates',
      ...(prds.length > 0 ? { prds } : {}),
      ...(evaluations.length > 0 ? { evaluations } : {}),
      ...(explicitCases.length > 0 ? { cases: explicitCases } : {}),
      ...(consent ? { consent: true } : {}),
      ...(freshKnowledgeCache ? { freshKnowledgeCache: true } : {})
    }
  }
}

export const hasRegressionSelectionArgs = (args) => args.some((arg) => SELECTION_FLAGS.has(arg))

export const assertPackageResultIdentity = (result, bundle, installer) => {
  if (
    result?.releaseTag !== bundle.tag ||
    result.releaseCommit !== bundle.commit ||
    result.releasePlatform !== bundle.platform ||
    result.artifactSha256 !== installer.sha256
  ) {
    throw new Error(
      'package E2E result does not match the candidate tag, commit, platform or installer'
    )
  }
}

export const assertPackageRegressionPassed = (result, bundle, installer) => {
  assertPackageResultIdentity(result, bundle, installer)
  if (
    result.status !== 'passed' ||
    !result.tests?.length ||
    !result.tests.every((test) => passedPackageTest(test, installer.sha256))
  ) {
    throw new Error('candidate requires actual passed package E2E case evidence')
  }
  {
    const passed = new Set(result.tests.flatMap((test) => test.cases.map(({ caseId }) => caseId)))
    const missing = RELEASE_CACHE_CASES.filter((caseId) => !passed.has(caseId))
    if (missing.length)
      throw new Error(`missing required packaged real cache gates: ${missing.join(', ')}`)
  }
}

export const assertSourceEvalsPassed = (result, bundle, evaluations) => {
  if (
    result?.schemaVersion !== 1 ||
    result.releaseTag !== bundle.tag ||
    result.releaseCommit !== bundle.commit ||
    result.status !== 'passed'
  ) {
    throw new Error('source evaluation evidence does not match the candidate or did not pass')
  }
  const passed = new Set(
    (result.evaluations || [])
      .filter((item) => item.status === 'passed' && item.cases > 0)
      .map((item) => item.evaluation)
  )
  const missing = evaluations.filter((id) => !passed.has(id))
  if (missing.length)
    throw new Error(`missing required source evaluation evidence: ${missing.join(', ')}`)
}

const splitEvaluationArgs = (args) => {
  const e2eArgs = []
  const evaluations = []
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] === '--evals') {
      evaluations.push(args[index + 1])
      index += 1
      continue
    }
    e2eArgs.push(args[index])
  }
  return { e2eArgs, evaluations: [...new Set(evaluations)] }
}

const runSourceEvaluations = async ({ bundle, evaluations, resultPath }) => {
  const { runTestWorkflow } = await import('../test/workflow.mjs')
  const { casesForEvaluations } = await import('../test/requirement-selection.mjs')
  const caseIds = evaluations.flatMap((evaluation) => casesForEvaluations([evaluation]).cases)
  const code = await runTestWorkflow(
    [...new Set(caseIds)].flatMap((caseId) => ['--case', caseId]),
    {}
  )
  const status = code === 0 ? 'passed' : 'failed'
  const result = {
    schemaVersion: 1,
    releaseTag: bundle.tag,
    releaseCommit: bundle.commit,
    evaluations: evaluations.map((evaluation) => ({
      evaluation,
      status,
      cases: casesForEvaluations([evaluation]).cases.length
    })),
    status
  }
  await writeFile(resultPath, `${JSON.stringify(result, null, 2)}\n`, 'utf8')
  return code
}

const runPackageRegression = async (bundlePath, resultPath, args) => {
  const { bundle, installer } = await resolveBundleInstaller(bundlePath)
  const source = process.env.NCURATOR_RELEASE_TEST_COMMIT || bundle.commit
  let previousResults = []
  try {
    const previous = JSON.parse(await readFile(resultPath, 'utf8'))
    assertPackageResultIdentity(previous, bundle, installer)
    previousResults = previous.tests || []
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
  const retestFiles = checkTestSources(
    process.env.NCURATOR_RELEASE_REPOSITORY,
    bundle.commit,
    previousResults,
    source
  )
  const { e2eArgs, evaluations } = splitEvaluationArgs(args)
  const { runTestWorkflow } = await import('../test/workflow.mjs')
  const code = await runTestWorkflow(
    ['--target', 'package', '--bundle', bundlePath, '--result', resultPath, ...e2eArgs],
    {
      retestFiles,
      gateCaseIds: RELEASE_CACHE_CASES,
      previousResults,
      testCommit: source === bundle.commit ? undefined : source
    }
  )
  if (code !== 0) return code
  const result = JSON.parse(await readFile(resultPath, 'utf8'))
  assertPackageRegressionPassed(result, bundle, installer)
  if (evaluations.length) {
    const evalsPath = resultPath.replace(/[^/\\]+$/u, SOURCE_EVALS_RESULT_FILE)
    const evalsCode = await runSourceEvaluations({
      bundle,
      evaluations,
      resultPath: evalsPath
    })
    if (evalsCode !== 0) return evalsCode
  }
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  const [bundlePath, resultPath, ...args] = process.argv.slice(2)
  if (!bundlePath || !resultPath)
    throw new Error('release regression requires bundle and result paths')
  runPackageRegression(bundlePath, resultPath, args)
    .then((code) => {
      process.exit(code)
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
}
