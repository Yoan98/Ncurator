import { casesForRequirements } from '../test/requirement-selection.mjs'
import { checkTestSources } from './shared/test-source.mjs'
import { realpathSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { resolveBundleInstaller } from './artifact-bundle.mjs'
import { passedPackageTest } from '../test/e2e-results.mjs'

const valueAfter = (args, name) => {
  const index = args.indexOf(name)
  if (index < 0) return ''
  const value = args[index + 1]
  if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
  return value
}

const VALUE_OPTIONS = new Set([
  '--tag',
  '--test-commit',
  '--domain',
  '--suite',
  '--group',
  '--case',
  '--requirement',
  '--impact-reason'
])
const FLAG_OPTIONS = new Set([
  '--prepare-only',
  '--test-only',
  '--publish-only',
  '--gates-only',
  '--fresh-knowledge-cache'
])

export const validateReleaseArgs = (args, { allowRecheck = false } = {}) => {
  if (args.includes('--test-commit') && !args.includes('--test-only'))
    throw new Error('--test-commit requires --test-only')
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]
    if (VALUE_OPTIONS.has(argument)) {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) {
        throw new Error(`${argument} requires a value`)
      }
      index += 1
      continue
    }
    if (FLAG_OPTIONS.has(argument) || (allowRecheck && argument === '--recheck-only')) continue
    throw new Error(`unknown argument: ${argument}`)
  }
}

export const readRegressionSelection = (args) => {
  const domain = valueAfter(args, '--domain')
  const suite = valueAfter(args, '--suite')
  const groups = []
  const caseIds = []
  const requirements = []
  for (let index = 0; index < args.length; index += 1) {
    const name = args[index]
    if (name === '--group' || name === '--case' || name === '--requirement') {
      const value = args[index + 1]
      if (!value || value.startsWith('--')) throw new Error(`${name} requires a value`)
      if (name === '--group') groups.push(value)
      else if (name === '--requirement') requirements.push(value)
      else caseIds.push(value)
      index += 1
    }
  }
  const freshKnowledgeCache = args.includes('--fresh-knowledge-cache')

  if (suite && !domain) throw new Error('--suite requires --domain')
  if (groups.length > 0 && (!domain || !suite)) {
    throw new Error('--group requires --domain and --suite')
  }

  const gatesOnly = args.includes('--gates-only')
  const impactReason = valueAfter(args, '--impact-reason').trim()
  if (requirements.length) {
    if (
      !args.includes('--test-only') ||
      gatesOnly ||
      domain ||
      suite ||
      groups.length ||
      caseIds.length
    )
      throw new Error('--requirement requires --test-only and cannot be mixed with other selectors')
    caseIds.push(...casesForRequirements(requirements))
  }
  if (gatesOnly && (domain || suite || groups.length || caseIds.length))
    throw new Error('--gates-only cannot be mixed with other regression selectors')
  if (gatesOnly && !impactReason) throw new Error('--gates-only requires --impact-reason')
  if (!gatesOnly && impactReason) throw new Error('--impact-reason requires --gates-only')
  if (gatesOnly) caseIds.push(...RELEASE_CACHE_CASES)

  const workflowArgs = []
  if (domain) workflowArgs.push('--domain', domain)
  if (suite) workflowArgs.push('--suite', suite)
  for (const group of groups) workflowArgs.push('--group', group)
  for (const caseId of caseIds) workflowArgs.push('--case', caseId)
  if (freshKnowledgeCache) workflowArgs.push('--fresh-knowledge-cache')

  const selected = Boolean(domain || suite || groups.length > 0 || caseIds.length > 0)
  return {
    workflowArgs,
    state: {
      mode: selected ? 'selected' : 'full',
      ...(gatesOnly ? { gatesOnly, impactReason } : {}),
      ...(domain ? { domain } : {}),
      ...(suite ? { suite } : {}),
      ...(groups.length > 0 ? { groups } : {}),
      ...(requirements.length ? { requirements: [...new Set(requirements)] } : {}),
      ...(caseIds.length > 0 ? { cases: caseIds } : {}),
      ...(freshKnowledgeCache ? { freshKnowledgeCache: true } : {})
    }
  }
}

export const hasRegressionSelectionArgs = (args) =>
  args.some((arg) =>
    [
      '--domain',
      '--suite',
      '--group',
      '--case',
      '--requirement',
      '--fresh-knowledge-cache',
      '--gates-only',
      '--impact-reason'
    ].includes(arg)
  )
export const RELEASE_CACHE_CASES = ['prefix-cache-retain-live', 'subagent-prefix-cache-retain-live']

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
  if (bundle.distribution !== 'international') {
    const passed = new Set(result.tests.flatMap((test) => test.cases.map(({ caseId }) => caseId)))
    const missing = RELEASE_CACHE_CASES.filter((caseId) => !passed.has(caseId))
    if (missing.length)
      throw new Error(`missing required packaged real cache gates: ${missing.join(', ')}`)
  }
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
  const { runTestWorkflow } = await import('../test/workflow.mjs')
  const code = await runTestWorkflow(
    [
      '--type',
      'e2e',
      '--target',
      'package',
      '--bundle',
      bundlePath,
      '--result',
      resultPath,
      ...args
    ],
    {
      retestFiles,
      gateCaseIds: RELEASE_CACHE_CASES,
      previousResults,
      testCommit: source === bundle.commit ? undefined : source
    }
  )
  if (code !== 0) return code
  assertPackageRegressionPassed(JSON.parse(await readFile(resultPath, 'utf8')), bundle, installer)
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
