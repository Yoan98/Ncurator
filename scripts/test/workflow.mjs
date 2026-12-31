import {
  casesForEvaluations,
  casesForRequirements,
  consentCaseIds
} from './requirement-selection.mjs'
import { readTestCaseIds } from './case-ids.mjs'
import { createWindowsLiveProxyPreflight } from '../release/shared/live-proxy-preflight.mjs'
import { readE2ESeedFixtures } from './e2e-seed-metadata.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseEnv } from 'node:util'
import {
  SERIAL_PACKAGE_ACCOUNT_CASES,
  readE2ECaseResults,
  mergeE2ETestResults,
  passedPackageTest,
  runE2EGates
} from './e2e-results.mjs'
import { spawn, spawnSync } from 'node:child_process'
import {
  preparePackagedE2EApplication,
  readPackagedKnowledgeCacheIdentity
} from './package-app.mjs'
import { createKnowledgeCacheIdentity } from '../build/runtime/knowledge-cache-identity.mjs'
import {
  resolveKnowledgeSeedRoot,
  cloneKnowledgeEntries,
  withSeedLock
} from './knowledge-seed-store.mjs'

const ROOT = process.cwd()
const require = createRequire(import.meta.url)
const TESTS_ROOT = path.join(ROOT, 'tests')
const TEST_CASES_ROOT = path.join(TESTS_ROOT, 'case')
const EVALS_OFFICE = path.join(TEST_CASES_ROOT, 'evals', 'ai', 'harness', 'office')
const OFFICE_HOLDOUT = path.join(EVALS_OFFICE, 'holdout')
const WECHAT_LIVE = 'human-computer-use-wechat-delivery-live'
const COMPUTER_USE_E2E = path.join(TEST_CASES_ROOT, 'e2e', 'workbench', 'run', 'computer-use')
const UNIT_ROOT = path.join(TEST_CASES_ROOT, 'unit')
const resolveLocalBin = (name) =>
  path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? `${name}.cmd` : name)
const PNPM_BIN = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
const VITEST_CLI = path.join(path.dirname(require.resolve('vitest/package.json')), 'vitest.mjs')
const E2E_CONTRACT_SCRIPT = path.join(ROOT, 'scripts', 'test', 'validate-e2e-contract.mjs')
const TEST_ARCHITECTURE_SCRIPT = path.join(
  ROOT,
  'scripts',
  'test',
  'validate-test-architecture.mjs'
)
const ELECTRON_VITE_BIN = resolveLocalBin('electron-vite')
const NATIVE_PREPARE_SCRIPT = path.join(ROOT, 'scripts', 'build', 'native', 'better-sqlite3.mjs')
const NODE_PTY_NATIVE_PREPARE_SCRIPT = path.join(ROOT, 'scripts', 'build', 'native', 'node-pty.mjs')
const BETTER_SQLITE_NATIVE_BINDING_ENV = 'NCURATOR_BETTER_SQLITE3_NATIVE_BINDING'
const LIVE_BACKEND_NODE_OLD_SPACE_MB = 8192
const BACKEND_WORKERS = 6
const BACKEND_PERFORMANCE_FILES = new Set([path.join(ROOT, 'tests/case/unit/ai/docx-diff.test.ts')])
const E2E_WORKERS = 3
const LIVE_WORKERS = 3
const RUNNER_DEADLINE_MS = 60 * 60 * 1000
const DEADLINE_EXIT_CODE = 124
const STALE_E2E_TEMP_MAX_AGE_MS = 24 * 60 * 60 * 1000
const E2E_EXECUTION_CLASSES = new Set(['normal', 'live', 'exclusive'])
const USE_WINDOWS_SHELL = process.platform === 'win32'
const activeAsyncChildren = new Set()
let stoppingActiveChildren = false
const KNOWLEDGE_CACHE_ROOT = path.join(TESTS_ROOT, '.cache', 'workspace-knowledge')
const EMPTY_KNOWLEDGE_CACHE_STATS = {
  splitCacheHits: 0,
  splitCacheMisses: 0,
  vectorCacheHits: 0,
  vectorCacheMisses: 0
}

const expandEnvironmentReferences = (value) =>
  value.replace(/\$\{([A-Z][A-Z0-9_]*)\}/g, (_match, name) => String(process.env[name] || ''))

const loadRootEnv = () => {
  if (String(process.env.AI_TEST_DISABLE_DOTENV || '').trim() === '1') return
  let raw
  try {
    raw = readFileSync(path.resolve(ROOT, '.env'), 'utf8')
  } catch {
    return
  }
  for (const [key, value] of Object.entries(parseEnv(raw + '\n'))) {
    if (
      key === 'NCURATOR_SERVICE_ENV' ||
      key === 'NCURATOR_APP_SECRET_DESKTOP' ||
      key === 'NCURATOR_LOCAL_APP_SECRET_DESKTOP'
    )
      continue
    if (process.env[key]?.trim()) continue
    process.env[key] = expandEnvironmentReferences(value)
  }
}

loadRootEnv()

const removeNpmLifecycleEnv = () => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('npm_')) {
      delete process.env[key]
    }
  }
}

const parseArgs = (argv) => {
  const parsed = {
    caseIds: [],
    prdIds: [],
    evaluationIds: [],
    unitAll: false,
    unitCategories: [],
    consent: false,
    runs: 1,
    target: 'source',
    bundles: [],
    results: [],
    freshKnowledgeCache: false,
    help: false,
    unknownArgs: [],
    invalidArgs: []
  }
  const valueOptions = new Set([
    '--case',
    '--prd',
    '--evals',
    '--runs',
    '--target',
    '--bundle',
    '--result'
  ])

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index]
    const next = argv[index + 1]
    if (current === '--unit') {
      if (next && !next.startsWith('-')) {
        parsed.unitCategories.push(next)
        index += 1
      } else {
        parsed.unitAll = true
      }
      continue
    }
    if (current === '--consent') {
      parsed.consent = true
      continue
    }
    if (valueOptions.has(current)) {
      if (!next || next.startsWith('-')) {
        parsed.invalidArgs.push(`${current} requires a value`)
        continue
      }
      if (current === '--case') parsed.caseIds.push(next)
      if (current === '--prd') parsed.prdIds.push(next)
      if (current === '--evals') parsed.evaluationIds.push(next)
      if (current === '--target') parsed.target = next
      if (current === '--bundle') parsed.bundles.push(next)
      if (current === '--result') parsed.results.push(next)
      if (current === '--runs') {
        const runs = Number(next)
        if (!Number.isInteger(runs) || runs < 1) {
          parsed.invalidArgs.push('--runs must be a positive integer')
        } else {
          parsed.runs = runs
        }
      }
      index += 1
      continue
    }
    if (current === '--fresh-knowledge-cache') {
      parsed.freshKnowledgeCache = true
      continue
    }
    if (current === '--help' || current === '-h') {
      parsed.help = true
      continue
    }
    parsed.unknownArgs.push(current)
  }

  return parsed
}

const walk = async (target) => {
  const entries = await readdir(target, { withFileTypes: true })
  const files = []
  for (const entry of entries) {
    const resolved = path.join(target, entry.name)
    if (entry.isDirectory()) {
      files.push(...(await walk(resolved)))
      continue
    }
    files.push(resolved)
  }
  return files
}

const hashBuildDirectories = async (directories) => {
  const hash = createHash('sha256')
  for (const directory of directories) {
    const files = (await walk(directory)).sort()
    for (const filePath of files) {
      const relativePath = path.relative(ROOT, filePath).split(path.sep).join('/')
      hash.update(relativePath)
      hash.update('\0')
      hash.update(await readFile(filePath))
      hash.update('\0')
    }
  }
  return hash.digest('hex')
}

const readCaseKnowledgeStats = async (tests) => {
  const totals = { ...EMPTY_KNOWLEDGE_CACHE_STATS }
  let missingSummaries = 0
  for (const item of tests.flatMap((test) => test.cases || [])) {
    if (!item.logDir) continue
    try {
      const summary = JSON.parse(
        await readFile(
          path.join(ROOT, item.logDir, 'artifacts', 'knowledge-cache-summary.json'),
          'utf8'
        )
      )
      for (const key of Object.keys(totals)) totals[key] += Number(summary[key] || 0)
    } catch {
      missingSummaries += 1
    }
  }
  return { ...totals, missingSummaries, scope: 'case-computations-only' }
}

const prepareKnowledgeCache = async (input) => {
  const cachePath = path.join(KNOWLEDGE_CACHE_ROOT, 'v3', `${process.platform}-${process.arch}`)
  const seedRoot = input.pipeline ? resolveKnowledgeSeedRoot() : ''
  if (seedRoot) {
    await withSeedLock(seedRoot, async () => {
      if (input.fresh) {
        await rm(path.join(seedRoot, 'entries'), { recursive: true, force: true })
        await rm(path.join(seedRoot, 'manifests'), { recursive: true, force: true })
      } else {
        // Migrate only verified pure results, never runtime databases or locks.
        const legacy = process.env.NCURATOR_TEST_KNOWLEDGE_LEGACY_CACHE || cachePath
        await cloneKnowledgeEntries(legacy, path.join(seedRoot, 'entries'))
      }
    })
    process.stdout.write(`[test-workflow] persistent knowledge seed: ${seedRoot}\n`)
  } else if (input.fresh) await rm(cachePath, { recursive: true, force: true })
  await mkdir(cachePath, { recursive: true })
  return {
    knowledgeCacheEnabled: input.enabled !== false,
    knowledgeCachePath: cachePath,
    knowledgeCacheNamespace: input.namespace,
    buildFingerprint: input.buildFingerprint,
    env: {
      NCURATOR_WORKSPACE_KNOWLEDGE_CACHE: input.enabled === false ? '0' : '1',
      NCURATOR_WORKSPACE_KNOWLEDGE_CACHE_PATH: cachePath,
      NCURATOR_E2E_KNOWLEDGE_CACHE_NAMESPACE: input.namespace,
      NCURATOR_E2E_BUILD_FINGERPRINT: input.buildFingerprint,
      NCURATOR_E2E_KNOWLEDGE_SEED_ROOT: seedRoot,
      NCURATOR_E2E_KNOWLEDGE_SEED_IDENTITY: input.pipeline ? JSON.stringify(input.pipeline) : ''
    }
  }
}

const isE2EFile = (filePath) => path.basename(filePath).endsWith('.e2e.test.ts')
const isUnitFile = (filePath) => filePath.startsWith(path.join(TEST_CASES_ROOT, 'unit') + path.sep)
const isEvalsFile = (filePath) =>
  filePath.startsWith(path.join(TEST_CASES_ROOT, 'evals') + path.sep)
const toCaseId = (filePath) => path.basename(filePath).replace(/\.e2e\.test\.ts$|\.test\.ts$/u, '')

const readE2EExecutionClass = async (filePath) => {
  const source = await readFile(filePath, 'utf8')
  const matches = [...source.matchAll(/\bexecution\s*:\s*['"](normal|live|exclusive)['"]/gu)].map(
    (match) => match[1]
  )
  const declared = [...new Set(matches)]
  if (declared.length > 1) {
    throw new Error(`${path.relative(ROOT, filePath)} declares multiple E2E execution classes`)
  }
  const execution = declared[0] || 'normal'
  if (!E2E_EXECUTION_CLASSES.has(execution)) {
    throw new Error(`${path.relative(ROOT, filePath)} has unsupported execution class ${execution}`)
  }
  return execution
}

const buildKnowledgeCacheCaseKey = (testFile) => {
  const relativePath = path.relative(TEST_CASES_ROOT, testFile).split(path.sep).join('/')
  return `${toCaseId(testFile)}-${createHash('sha256').update(relativePath).digest('hex').slice(0, 12)}`
}

const buildDirectKnowledgeCacheEnv = async (env, testFile) => {
  const cachePath = String(env.NCURATOR_WORKSPACE_KNOWLEDGE_CACHE_PATH || '').trim()
  if (!cachePath) return env
  const caseKey = buildKnowledgeCacheCaseKey(testFile)
  const statsPath = path.join(cachePath, 'case-stats', caseKey, 'stats.json')
  await mkdir(path.dirname(statsPath), { recursive: true })
  return {
    ...env,
    NCURATOR_WORKSPACE_KNOWLEDGE_CACHE_STATS_PATH: statsPath,
    NCURATOR_E2E_KNOWLEDGE_CACHE_NAMESPACE: `${String(
      env.NCURATOR_E2E_KNOWLEDGE_CACHE_NAMESPACE || 'e2e'
    )}/${caseKey}`
  }
}

const caseIdsForFile = async (file) =>
  isUnitFile(file) ? [toCaseId(file)] : readTestCaseIds(file, await readFile(file, 'utf8'))

export const findTestFiles = async (input) => {
  const caseIds = new Set(input.caseIds || [])
  const categories = new Set(input.unitCategories || [])
  for (const category of categories) {
    const directory = path.join(UNIT_ROOT, category)
    const exists = await stat(directory)
      .then((entry) => entry.isDirectory())
      .catch(() => false)
    if (!exists) throw new Error(`unknown unit category: ${category}`)
  }
  const allFiles = (await walk(TEST_CASES_ROOT)).filter((file) => file.endsWith('.test.ts'))
  const selected = []
  for (const file of allFiles) {
    if (isUnitFile(file)) {
      const category = path.relative(UNIT_ROOT, file).split(path.sep)[0]
      if (input.unitAll || categories.has(category)) {
        selected.push(file)
        continue
      }
    }
    if (caseIds.size > 0 && (await caseIdsForFile(file)).some((id) => caseIds.has(id))) {
      selected.push(file)
    }
  }
  return [...new Set(selected)].sort()
}

const appendNodeOption = (existing, option) => {
  const current = String(existing || '').trim()
  if (!current) return option
  return current.includes(option) ? current : `${current} ${option}`.trim()
}

const buildCommandEnv = (overrides = {}, options = {}) => {
  const env = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (options.omitNpmEnv && key.startsWith('npm_')) continue
    env[key] = value
  }
  return {
    ...env,
    ...overrides
  }
}

const formatCommand = (bin, args) => [bin, ...args].join(' ')

const terminateProcessTree = (child) => {
  if (!child?.pid) return
  if (process.platform === 'win32') {
    spawnSync('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true
    })
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    try {
      child.kill('SIGKILL')
    } catch {
      // process already gone
    }
  }
}

const stopActiveChildren = (signal) => {
  if (stoppingActiveChildren) return
  stoppingActiveChildren = true
  process.stderr.write(
    `[test-workflow] received ${signal}; stopping ${String(activeAsyncChildren.size)} active test process tree(s)\n`
  )
  for (const child of activeAsyncChildren) terminateProcessTree(child)
  process.exit(signal === 'SIGINT' ? 130 : 143)
}

process.once('SIGINT', () => stopActiveChildren('SIGINT'))
process.once('SIGTERM', () => stopActiveChildren('SIGTERM'))

const runSpawn = (bin, args, env, omitNpmEnv) =>
  spawnSync(bin, args, {
    cwd: ROOT,
    stdio: 'inherit',
    shell: USE_WINDOWS_SHELL && /\.(cmd|bat)$/iu.test(bin),
    env: buildCommandEnv(env, { omitNpmEnv })
  })

const runSpawnAsync = (bin, args, env, omitNpmEnv, deadlineAt) =>
  new Promise((resolve) => {
    const remainingMs = deadlineAt - Date.now()
    if (remainingMs <= 0) {
      resolve(DEADLINE_EXIT_CODE)
      return
    }
    const controller = new AbortController()
    let settled = false
    let timedOut = false
    const finish = (code) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      activeAsyncChildren.delete(child)
      resolve(code)
    }
    const child = spawn(bin, args, {
      cwd: ROOT,
      stdio: 'inherit',
      shell: USE_WINDOWS_SHELL && /\.(cmd|bat)$/iu.test(bin),
      env: buildCommandEnv(env, { omitNpmEnv }),
      signal: controller.signal,
      detached: process.platform !== 'win32'
    })
    const timer = setTimeout(() => {
      timedOut = true
      process.stderr.write(
        `[test-workflow] deadline reached; stopping ${formatCommand(bin, args)}\n`
      )
      controller.abort()
      terminateProcessTree(child)
    }, remainingMs)
    activeAsyncChildren.add(child)
    child.once('error', (error) => {
      if (!timedOut) {
        process.stderr.write(
          `[test-workflow] command failed to start: ${formatCommand(bin, args)}\n${String(error)}\n`
        )
      }
      finish(timedOut ? DEADLINE_EXIT_CODE : 1)
    })
    child.once('exit', (code) => finish(timedOut ? DEADLINE_EXIT_CODE : (code ?? 1)))
  })

const reportSpawnFailure = (label, bin, args, result) => {
  if (result.error) {
    process.stderr.write(
      `[test-workflow] ${label} failed to start: ${formatCommand(bin, args)}\n${String(result.error)}\n`
    )
    return
  }
  if (typeof result.status !== 'number') {
    process.stderr.write(
      `[test-workflow] ${label} exited without a numeric status: ${formatCommand(bin, args)}\n`
    )
  }
}

const runCommandWithFallback = (input) => {
  if (input.preferFallback) {
    const fallbackResult = runSpawn(
      input.fallback.bin,
      input.fallback.args,
      input.env,
      input.omitNpmEnv
    )
    reportSpawnFailure('fallback command', input.fallback.bin, input.fallback.args, fallbackResult)
    if (typeof fallbackResult.status === 'number') return fallbackResult.status
    return 1
  }

  const primaryResult = runSpawn(input.primary.bin, input.primary.args, input.env, input.omitNpmEnv)

  if (!primaryResult.error) {
    reportSpawnFailure('primary command', input.primary.bin, input.primary.args, primaryResult)
    if (typeof primaryResult.status === 'number') return primaryResult.status
    return 1
  }

  reportSpawnFailure('primary command', input.primary.bin, input.primary.args, primaryResult)
  const fallbackResult = runSpawn(
    input.fallback.bin,
    input.fallback.args,
    input.env,
    input.omitNpmEnv
  )
  reportSpawnFailure('fallback command', input.fallback.bin, input.fallback.args, fallbackResult)
  if (typeof fallbackResult.status === 'number') return fallbackResult.status
  return 1
}

const prepareBetterSqliteNative = (target) => {
  const result = runSpawn(process.execPath, [NATIVE_PREPARE_SCRIPT, 'ensure', target])
  reportSpawnFailure(
    `native prepare ${target}`,
    process.execPath,
    [NATIVE_PREPARE_SCRIPT, 'ensure', target],
    result
  )
  if (typeof result.status === 'number') return result.status
  return 1
}

const prepareNodePtyNative = (target) => {
  const result = runSpawn(process.execPath, [NODE_PTY_NATIVE_PREPARE_SCRIPT, 'ensure', target])
  reportSpawnFailure(
    `node-pty native prepare ${target}`,
    process.execPath,
    [NODE_PTY_NATIVE_PREPARE_SCRIPT, 'ensure', target],
    result
  )
  if (typeof result.status === 'number') return result.status
  return 1
}

const resolveBetterSqliteNativeBinding = (target) => {
  const result = spawnSync(process.execPath, [NATIVE_PREPARE_SCRIPT, 'path', target], {
    cwd: ROOT,
    encoding: 'utf8',
    shell: USE_WINDOWS_SHELL,
    env: buildCommandEnv(undefined)
  })
  reportSpawnFailure(
    `native path ${target}`,
    process.execPath,
    [NATIVE_PREPARE_SCRIPT, 'path', target],
    result
  )
  if (result.status !== 0) {
    return { ok: false, env: {} }
  }
  const nativeBinding =
    String(result.stdout || '')
      .trim()
      .split(/\r?\n/u)
      .at(-1) || ''
  return {
    ok: nativeBinding.length > 0,
    env: nativeBinding ? { [BETTER_SQLITE_NATIVE_BINDING_ENV]: nativeBinding } : {}
  }
}

const runVitest = async (input) => {
  const extraArgs = ['--maxWorkers', String(input.workers)]
  const env = {
    ...(input.live
      ? {
          NODE_OPTIONS: appendNodeOption(
            process.env.NODE_OPTIONS,
            `--max-old-space-size=${String(LIVE_BACKEND_NODE_OLD_SPACE_MB)}`
          )
        }
      : {}),
    ...input.env,
    LANGSMITH_TRACING: input.live && process.env.LANGSMITH_TRACING !== 'false' ? 'true' : 'false'
  }
  const caseArgs = input.testNamePattern ? ['--testNamePattern', input.testNamePattern] : []
  const commandArgs = [
    'run',
    ...(input.report ? ['--reporter=default', '--reporter=json', '--outputFile.json=' + input.report] : []),
    '--config',
    input.configPath,
    ...extraArgs,
    ...caseArgs,
    ...input.testFiles.map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
  ]
  return await runSpawnAsync(
    process.execPath,
    [VITEST_CLI, ...commandArgs],
    env,
    input.configPath.includes('e2e'),
    input.deadlineAt
  )
}

export const partitionNodeTestFiles = (testFiles) => ({
  performanceFiles: testFiles.filter((filePath) => BACKEND_PERFORMANCE_FILES.has(filePath)),
  regularFiles: testFiles.filter((filePath) => !BACKEND_PERFORMANCE_FILES.has(filePath))
})

const buildE2EApp = (env) => {
  return runCommandWithFallback({
    env,
    preferFallback: true,
    primary: {
      bin: PNPM_BIN,
      args: ['exec', 'electron-vite', 'build']
    },
    fallback: {
      bin: ELECTRON_VITE_BIN,
      args: ['build']
    }
  })
}

const validateE2EContract = () => {
  const result = runSpawn(process.execPath, [E2E_CONTRACT_SCRIPT], undefined, true)
  if (result.error || typeof result.status !== 'number') return 1
  return result.status
}

const validateTestArchitecture = () => {
  const result = runSpawn(process.execPath, [TEST_ARCHITECTURE_SCRIPT], undefined, true)
  if (result.error || typeof result.status !== 'number') return 1
  return result.status
}

const runE2ETestFilesConcurrently = async (
  testFiles,
  targets,
  testNamePattern,
  deadlineAt,
  configPath = 'vitest.e2e.config.mts',
  { gateCaseIds = [], previousResults = [], retestFiles, requireEvidence = false } = {}
) => {
  const fileTasks = await Promise.all(
    testFiles.map(async (testFile) => ({
      testFile,
      execution: await readE2EExecutionClass(testFile)
    }))
  )
  const tasks = targets
    .flatMap((target) =>
      fileTasks
        .map((task) => ({
          ...task,
          targetId: target.id,
          env: target.env
        }))
    )
    .map((task, index) => ({ ...task, index }))
  const runnableTasks = tasks
  const gateTasks = runnableTasks.filter((task) => gateCaseIds.includes(toCaseId(task.testFile)))
  const accountTasks = runnableTasks.filter(
    (task) =>
      task.env.NCURATOR_E2E_EXECUTABLE &&
      SERIAL_PACKAGE_ACCOUNT_CASES.includes(toCaseId(task.testFile))
  )
  const concurrentTasks = runnableTasks.filter(
    (task) =>
      task.execution !== 'exclusive' && !gateTasks.includes(task) && !accountTasks.includes(task)
  )
  const exclusiveTasks = runnableTasks.filter(
    (task) =>
      task.execution === 'exclusive' && !gateTasks.includes(task) && !accountTasks.includes(task)
  )
  const results = []
  let exitCode = 0
  let liveActive = 0
  let completed = 0
  const activeByTarget = new Map()

  const recordDeadline = (task) => {
    exitCode = DEADLINE_EXIT_CODE
    const previousResultIndex = results.findIndex((result) => result.index === task.index)
    const previousResult = previousResultIndex >= 0 ? results[previousResultIndex] : undefined
    const taskResult = {
      index: task.index,
      file: path.relative(ROOT, task.testFile),
      targetId: task.targetId,
      execution: task.execution,
      status: 'timed_out',
      exitCode: DEADLINE_EXIT_CODE,
      attempts: Number(previousResult?.attempts || 0)
    }
    if (previousResultIndex >= 0) results[previousResultIndex] = taskResult
    else results.push(taskResult)
  }

  const readTaskEvidence = async (task) => {
    const relativeFile = path.relative(ROOT, task.testFile)
    const pattern = testNamePattern
    const caseIds = readTestCaseIds(task.testFile, await readFile(task.testFile, 'utf8')).filter(
      (id) => !pattern || new RegExp(pattern, 'u').test(id)
    )
    const previous = previousResults.find(
      (test) => test.file === relativeFile && test.targetId === task.targetId
    )
    return {
      caseIds,
      reusable:
        previous &&
        !retestFiles?.has(relativeFile) &&
        passedPackageTest(previous, task.env.NCURATOR_E2E_ARTIFACT_SHA256) &&
        caseIds.length > 0 &&
        caseIds.every((id) => previous.cases.some((item) => item.caseId === id))
          ? previous
          : undefined
    }
  }

  const probeWindowsProxy = createWindowsLiveProxyPreflight()
  const preflightTasks = async (stageTasks, phase) => {
    if (process.platform !== 'win32') return true
    try {
      const packageTasks = stageTasks.filter((task) => task.env.NCURATOR_E2E_EXECUTABLE)
      const pendingFiles = (
        await Promise.all(
          packageTasks.map(async (task) =>
            (await readTaskEvidence(task)).reusable ? null : task.testFile
          )
        )
      ).filter(Boolean)
      await probeWindowsProxy([...new Set(pendingFiles)])
      return true
    } catch (error) {
      process.stderr.write(`[release-preflight:${phase}] ${error.message}\n`)
      return false
    }
  }

  const runTask = async (task) => {
    const relativeFile = path.relative(ROOT, task.testFile)
    completed += 1
    process.stdout.write(
      `[test-workflow] e2e ${String(completed)}/${String(tasks.length)} [${task.targetId}/${task.execution}] ${relativeFile}\n`
    )
    const { caseIds, reusable: previous } = await readTaskEvidence(task)
    if (previous) {
      results.push({ ...previous, index: task.index, reused: true })
      process.stdout.write(`[test-workflow] reuse passed package evidence: ${relativeFile}\n`)
      return { code: 0 }
    }
    const startedAt = Date.now()
    const caseEnv = { ...(await buildDirectKnowledgeCacheEnv(task.env, task.testFile)) }
    if (path.dirname(task.testFile) === COMPUTER_USE_E2E)
      caseEnv.NCURATOR_EDITOR_E2E_CASE = toCaseId(task.testFile)
    if (
      caseEnv.NCURATOR_E2E_KNOWLEDGE_SEED_ROOT &&
      caseEnv.NCURATOR_WORKSPACE_KNOWLEDGE_CACHE === '1'
    ) {
      caseEnv.NCURATOR_E2E_SEED_FIXTURES = JSON.stringify(
        readE2ESeedFixtures(task.testFile, await readFile(task.testFile, 'utf8'), testNamePattern)
      )
      caseEnv.NCURATOR_E2E_SEED_PREPARED = '1'
    }
    let code = await runVitest({
      configPath,
      testFiles: [task.testFile],
      env: caseEnv,
      testNamePattern,
      workers: 1,
      deadlineAt
    })
    const verifyCases = requireEvidence || task.env.NCURATOR_E2E_APP_TARGET === 'package'
    const cases = verifyCases
      ? await readE2ECaseResults({ root: ROOT, testFile: task.testFile, startedAt, caseIds })
      : []
    if (
      verifyCases &&
      code === 0 &&
      (cases.length === 0 || cases.some((item) => item.status !== 'passed'))
    ) {
      code = 1
      process.stderr.write(
        `[test-workflow] missing or failed actual case evidence: ${relativeFile}\n`
      )
    }
    const previousResultIndex = results.findIndex((result) => result.index === task.index)
    const taskResult = {
      index: task.index,
      file: relativeFile,
      targetId: task.targetId,
      execution: task.execution,
      status: code === 0 ? 'passed' : code === DEADLINE_EXIT_CODE ? 'timed_out' : 'failed',
      exitCode: code,
      durationMs: Date.now() - startedAt,
      cases,
      attempts: 1
    }
    if (previousResultIndex >= 0) results[previousResultIndex] = taskResult
    else results.push(taskResult)
    return {
      code,
      cachePath: String(caseEnv.NCURATOR_WORKSPACE_KNOWLEDGE_CACHE_PATH || '').trim()
    }
  }

  if (!(await preflightTasks(gateTasks, 'cache-gates'))) {
    return { exitCode: 1, results }
  }
  const gateFailure = await runE2EGates(gateTasks, (task) => runTask(task))
  if (gateFailure) {
    process.stderr.write(
      `[release-cache-gate] ${toCaseId(gateFailure.task.testFile)} failed. Regression stopped. Check the original log and follow doc/deploy/release.md for retries.\n`
    )
    return {
      exitCode: gateFailure.code,
      results: results.sort((left, right) => left.index - right.index)
    }
  }

  if (
    !(await preflightTasks(
      runnableTasks.filter((task) => !gateTasks.includes(task)),
      'selected-cases'
    ))
  ) {
    return { exitCode: 1, results }
  }

  for (const task of accountTasks) {
    if (Date.now() >= deadlineAt) recordDeadline(task)
    else await runTask(task)
  }

  const pending = [...concurrentTasks]
  const active = new Set()
  while (pending.length > 0 || active.size > 0) {
    while (pending.length > 0 && active.size < E2E_WORKERS && Date.now() < deadlineAt) {
      const nextIndex = pending.findIndex((task) => {
        if (task.execution === 'live' && liveActive >= LIVE_WORKERS) return false
        const targetLimit = E2E_WORKERS
        return Number(activeByTarget.get(task.targetId) || 0) < targetLimit
      })
      if (nextIndex < 0) break
      const [task] = pending.splice(nextIndex, 1)
      if (task.execution === 'live') liveActive += 1
      activeByTarget.set(task.targetId, Number(activeByTarget.get(task.targetId) || 0) + 1)
      let running
      running = runTask(task).finally(() => {
        if (task.execution === 'live') liveActive -= 1
        activeByTarget.set(
          task.targetId,
          Math.max(0, Number(activeByTarget.get(task.targetId) || 0) - 1)
        )
        active.delete(running)
      })
      active.add(running)
    }
    if (Date.now() >= deadlineAt && pending.length > 0) {
      for (const task of pending.splice(0)) recordDeadline(task)
    }
    if (active.size > 0) await Promise.race(active)
  }

  for (let index = 0; index < exclusiveTasks.length; index += 1) {
    const task = exclusiveTasks[index]
    if (Date.now() >= deadlineAt) {
      for (const remaining of exclusiveTasks.slice(index)) recordDeadline(remaining)
      break
    }
    await runTask(task)
  }

  exitCode = results.reduce((code, result) => {
    if (result.exitCode === DEADLINE_EXIT_CODE) return DEADLINE_EXIT_CODE
    return code || result.exitCode
  }, 0)

  return {
    exitCode,
    results: results.sort((left, right) => left.index - right.index)
  }
}

const cleanupStaleE2ETempRoot = async (e2eTempRoot) => {
  let entries = []
  try {
    entries = await readdir(e2eTempRoot, { withFileTypes: true })
  } catch {
    return 0
  }
  const now = Date.now()
  let removedCount = 0
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith('ncurator-')) continue
    const entryPath = path.join(e2eTempRoot, entry.name)
    try {
      const entryStat = await stat(entryPath)
      if (now - entryStat.mtimeMs <= STALE_E2E_TEMP_MAX_AGE_MS) continue
      await rm(entryPath, { recursive: true, force: true })
      removedCount += 1
    } catch {
      // 单个残留目录清理失败不阻断本次 run
    }
  }
  return removedCount
}

export const includeReleaseGateSelection = async (input, selectedFiles) => {
  if (input.target !== 'package' || !input.gateCaseIds?.length)
    return { input, testFiles: selectedFiles }
  const gates = await findTestFiles({ ...input, caseIds: input.gateCaseIds })
  const gateFiles = input.gateCaseIds.map((caseId) => {
    const file = gates.find((filePath) => toCaseId(filePath) === caseId)
    if (!file) throw new Error(`Missing required package gate file: ${caseId}`)
    return file
  })
  return {
    input: { ...input, caseIds: [...new Set([...input.caseIds, ...input.gateCaseIds])] },
    testFiles: [...new Set([...gateFiles, ...selectedFiles])]
  }
}

export const assertEvaluationResults = (report, expected) => {
  const passed = report.testResults.flatMap((file) => file.assertionResults)
    .filter((test) => test.status === 'passed')
    .map((test) => test.title.split(/\s+/u).at(-1))
  if (!report.success || passed.length !== expected.length || expected.some((id) => !passed.includes(id))) {
    throw new Error('评估运行结果与所选场景不符，预期 ' + expected.join(', ') + '，通过 ' + passed.join(', '))
  }
}

const runUnitAndEvalFiles = async (input, testFiles, kind, runtimeEnv, testNamePattern) => {
  const { performanceFiles, regularFiles } = partitionNodeTestFiles(testFiles)
  const groups = [
    {
      configPath: 'vitest.node.config.mts',
      testFiles: performanceFiles,
      env: runtimeEnv,
      workers: 1,
      deadlineAt: input.deadlineAt
    },
    {
      configPath: kind === 'evals' ? 'vitest.evals.config.mts' : 'vitest.node.config.mts',
      testFiles: regularFiles,
      env: runtimeEnv,
      live: kind === 'evals',
      workers: kind === 'evals' ? LIVE_WORKERS : BACKEND_WORKERS,
      deadlineAt: input.deadlineAt
    }
  ].filter((group) => group.testFiles.length > 0)
  let exitCode = 0
  for (const group of groups) {
    if (kind === 'unit') {
      const code = await runVitest(group)
      if (code !== 0) exitCode = code
      continue
    }
    const expected = (await Promise.all(group.testFiles.map(caseIdsForFile))).flat()
      .filter((id) => input.caseIds.includes(id))
    const report = path.join(TESTS_ROOT, '.tmp', 'evals-' + randomUUID() + '.json')
    await mkdir(path.dirname(report), { recursive: true })
    try {
      const code = await runVitest({ ...group, testNamePattern, report })
      if (code !== 0) return code
      assertEvaluationResults(JSON.parse(await readFile(report, 'utf8')), expected)
    } finally {
      await rm(report, { force: true })
    }
  }
  return exitCode
}

const runSelection = async (input) => {
  // --prd / --evals expand to case ids; each id runs wherever it is declared
  // (unit, eval or product E2E) in the same run, with one deduplicated file set.
  let files = await findTestFiles(input)
  const declared = new Set((await Promise.all(files.map(caseIdsForFile))).flat())
  const missing = input.caseIds.filter((id) => !declared.has(id))
  if (missing.length) throw new Error(`no test cases match ${missing.join(', ')}`)
  const withGates = await includeReleaseGateSelection(input, files)
  input = withGates.input
  files = withGates.testFiles

  const unitFiles = files.filter(isUnitFile)
  const evalsFiles = files.filter(isEvalsFile)
  const e2eFiles = files.filter((file) => isE2EFile(file))
  const hasE2E = e2eFiles.length > 0
  const hasUnit = unitFiles.length > 0
  const hasEvals = evalsFiles.length > 0

  if (hasE2E) {
    const validationCode = validateE2EContract()
    if (validationCode !== 0) return { exitCode: validationCode, e2eResults: [] }
  }

  const sendingWechat = input.caseIds.includes(WECHAT_LIVE)
  if (
    sendingWechat ||
    (hasE2E &&
      input.target === 'source' &&
      e2eFiles.some((file) => path.dirname(file) === COMPUTER_USE_E2E))
  ) {
    const { ensureDevelopmentComputerUse } = await import('../build/computer-use/prepare.mjs')
    await ensureDevelopmentComputerUse()
  }

  let runtimeEnv = input.e2eEnv || {}
  if (evalsFiles.some((file) => path.dirname(file) === OFFICE_HOLDOUT))
    runtimeEnv.NCURATOR_OFFICE_HOLDOUT_RUN = '1'
  if (sendingWechat) runtimeEnv.NCURATOR_WECHAT_LIVE_RUN = WECHAT_LIVE

  let e2eTargets = input.e2eTargets || []
  if (hasE2E) {
    const e2eTempRoot = path.resolve(
      String(process.env.NCURATOR_E2E_TEMP_ROOT || '').trim() ||
        (process.platform === 'win32'
          ? path.join(homedir(), '.ncurator', 'e2e')
          : path.join(TESTS_ROOT, '.tmp', 'e2e'))
    )
    await mkdir(e2eTempRoot, { recursive: true })
    const probe = path.join(e2eTempRoot, randomUUID())
    await mkdir(probe)
    await rm(probe, { recursive: true })
    const removedTempCount = await cleanupStaleE2ETempRoot(e2eTempRoot)
    if (removedTempCount > 0) {
      process.stdout.write(
        `[test-workflow] cleaned ${removedTempCount} stale E2E temp dir(s) in ${e2eTempRoot}\n`
      )
    }
    runtimeEnv = { ...runtimeEnv, NCURATOR_E2E_TEMP_ROOT: e2eTempRoot }
    e2eTargets = e2eTargets.map((target) => ({
      ...target,
      env: { ...target.env, NCURATOR_E2E_TEMP_ROOT: e2eTempRoot }
    }))
  }

  if (hasE2E && input.target === 'package') {
    const nativeCode = prepareBetterSqliteNative('node')
    if (nativeCode !== 0) return { exitCode: nativeCode, e2eResults: [] }
  }
  const needsNodeNative = hasUnit || hasEvals
  const needsElectronNative = hasE2E && input.target === 'source'
  if (needsNodeNative || needsElectronNative) {
    const nativeTarget = needsElectronNative ? 'electron' : 'node'
    const nativeCode = prepareBetterSqliteNative(nativeTarget)
    if (nativeCode !== 0) return { exitCode: nativeCode, e2eResults: [] }
    const nodePtyNativeCode = prepareNodePtyNative(nativeTarget)
    if (nodePtyNativeCode !== 0) return { exitCode: nodePtyNativeCode, e2eResults: [] }
    const nativeBinding = resolveBetterSqliteNativeBinding(nativeTarget)
    if (!nativeBinding.ok) return { exitCode: 1, e2eResults: [] }
    runtimeEnv = { ...nativeBinding.env, ...runtimeEnv }
  }

  if (hasE2E && input.target === 'source') {
    const buildCode = buildE2EApp(runtimeEnv)
    if (buildCode !== 0) return { exitCode: buildCode, e2eResults: [] }
    runtimeEnv.NCURATOR_E2E_APP_TARGET = 'source'
    const buildFingerprint = await hashBuildDirectories([
      path.join(ROOT, 'out', 'main'),
      path.join(ROOT, 'out', 'preload')
    ])
    const knowledgeCache = await prepareKnowledgeCache({
      namespace: 'source',
      pipeline: JSON.parse(
        await readFile(path.join(ROOT, 'out', 'main', 'knowledge-cache-identity.json'), 'utf8')
      ),
      buildFingerprint,
      fresh: input.freshKnowledgeCache
    })
    runtimeEnv = { ...runtimeEnv, ...knowledgeCache.env }
    e2eTargets = [{ id: 'source', env: runtimeEnv }]
  }

  if (hasEvals) {
    const cache = await prepareKnowledgeCache({
      namespace: 'evals',
      buildFingerprint: '',
      fresh: input.freshKnowledgeCache
    })
    runtimeEnv = {
      ...runtimeEnv,
      ...cache.env,
      NCURATOR_KNOWLEDGE_IDENTITY: JSON.stringify(await createKnowledgeCacheIdentity(ROOT))
    }
  }

  const escapedIds = input.caseIds.map((id) => id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  const testNamePattern = escapedIds.length ? `(?:^|\\s)(?:${escapedIds.join('|')})$` : ''

  let exitCode = 0
  const e2eResults = []
  if (hasUnit) {
    exitCode = await runUnitAndEvalFiles(input, unitFiles, 'unit', input.e2eEnv || {})
  }
  for (let iteration = 0; hasEvals && exitCode === 0 && iteration < input.runs; iteration += 1) {
    exitCode = await runUnitAndEvalFiles(input, evalsFiles, 'evals', runtimeEnv, testNamePattern)
  }
  if (exitCode === 0 && hasE2E) {
    for (let iteration = 0; iteration < input.runs; iteration += 1) {
      const runResult = await runE2ETestFilesConcurrently(
        e2eFiles,
        e2eTargets,
        testNamePattern,
        input.deadlineAt,
        'vitest.e2e.config.mts',
        {
          requireEvidence: Boolean(input.caseIds.length),
          gateCaseIds: input.gateCaseIds,
          previousResults: input.previousResults,
          retestFiles: input.retestFiles
        }
      )
      e2eResults.push(...runResult.results)
      if (runResult.exitCode !== 0) {
        exitCode = runResult.exitCode
        break
      }
    }
  }
  return { exitCode, e2eResults }
}

const USAGE = `CubeBun 测试入口

用法（pnpm 需要 -- 透传参数）:
  pnpm test -- --case <caseId> ...       运行指定场景，可重复传入
  pnpm test -- --prd <需求编号> ...       运行该需求的产品 E2E
  pnpm test -- --evals <EV-编号> ...      运行该评估编号的 Evals
  pnpm test -- --unit [分类 ...]          运行全部或指定分类的 Unit

选项:
  --case <caseId>              指定场景，可重复传入；Unit 用文件名
  --prd <需求编号>              展开该需求关联的 E2E 场景，可重复传入
  --evals <EV-编号>             展开该评估编号关联的 Evals 用例，可重复传入
  --unit [分类 ...]             不传分类运行全部 Unit；传分类按目录选择
  --consent                     允许运行 requiresConsent 场景
  --runs <n>                    E2E 和 Evals 重复次数，默认 1
  --fresh-knowledge-cache       删除知识库缓存强制重建
  -h, --help                    显示本帮助并退出

注意:
  必须显式选择范围；不传入任何选择参数会直接报错，不提供全量入口。
  真实模型调用与外部服务消耗真实额度，按授权范围选择。
`

export const resolveSelection = async (args) => {
  args.caseIds = [...new Set([
    ...args.caseIds,
    ...casesForRequirements(args.prdIds),
    ...casesForEvaluations(args.evaluationIds)
  ])]
  if (args.caseIds.includes(WECHAT_LIVE) &&
      (!args.consent || args.runs !== 1 || args.caseIds.length !== 1 || args.evaluationIds.length ||
        args.prdIds.length || args.unitAll || args.unitCategories.length || args.target !== 'source')) {
    throw new Error('微信真实发送只能通过 --case 单独指定并加 --consent 执行一次。')
  }
  args.unitCategories = [...new Set(args.unitCategories)]
  return args
}

export const runTestWorkflow = async (argv, options = {}) => {
  removeNpmLifecycleEnv()
  const args = parseArgs(argv)
  args.gateCaseIds = options.gateCaseIds || []
  args.previousResults = options.previousResults || []
  args.retestFiles = options.retestFiles
  if (args.help) {
    process.stdout.write(USAGE)
    process.exit(0)
  }
  if (args.unknownArgs.length > 0) {
    process.stderr.write(`unknown arguments: ${args.unknownArgs.join(' ')}\n\n`)
    process.stderr.write(USAGE)
    process.exit(2)
  }
  if (args.invalidArgs.length > 0) {
    process.stderr.write(`invalid arguments: ${args.invalidArgs.join('; ')}\n\n`)
    process.stderr.write(USAGE)
    process.exit(2)
  }
  const configuredDeadlineMs = Number(process.env.NCURATOR_TEST_RUNNER_DEADLINE_MS || 0)
  const deadlineAt =
    Date.now() +
    (Number.isFinite(configuredDeadlineMs) && configuredDeadlineMs > 0
      ? configuredDeadlineMs
      : RUNNER_DEADLINE_MS)

  if (!['source', 'package'].includes(args.target)) {
    throw new Error(`unsupported --target: ${args.target}`)
  }
  if (args.target === 'package' && args.bundles.length === 0) {
    throw new Error('--target package 必须提供 --bundle <release-bundle.json>')
  }
  if (args.target !== 'package' && args.bundles.length > 0) {
    throw new Error('--bundle 只能与 --target package 一起使用')
  }
  if (args.target !== 'package' && args.results.length > 0) {
    throw new Error('--result 只能与 --target package 一起使用')
  }

  await resolveSelection(args)
  const hasSelection =
    args.caseIds.length > 0 || args.unitAll || args.unitCategories.length > 0
  if (!hasSelection) {
    process.stderr.write('必须显式选择测试范围：--case、--prd、--evals 或 --unit\n\n')
    process.stderr.write(USAGE)
    process.exit(2)
  }

  // Case selection already runs the full architecture check when it reads --links.
  if (!args.caseIds.length) {
    const architectureValidationCode = validateTestArchitecture()
    if (architectureValidationCode !== 0) process.exit(architectureValidationCode)
  }

  if (args.caseIds.length > 0) {
    const consentCases = new Set(consentCaseIds())
    const blocked = args.caseIds.filter((id) => consentCases.has(id))
    if (blocked.length > 0 && !args.consent) {
      throw new Error(
        `以下场景需要显式授权，请确认后加 --consent：${blocked.join(', ')}`
      )
    }
  }

  let exitCode = 0
  let packageTargets = []

  try {
    if (args.target === 'package' && args.caseIds.length > 0) {
      if (args.results.length > 0 && args.results.length !== args.bundles.length) {
        throw new Error(
          'each --bundle must have a matching --result when result paths are provided'
        )
      }
      for (const [index, bundle] of args.bundles.entries()) {
        const session = await preparePackagedE2EApplication(bundle, {
          resultPath: args.results[index] || ''
        })
        const target = {
          id: session.releasePlatform,
          env: { ...session.env },
          session,
          knowledgeCache: {
            knowledgeCacheEnabled: false,
            knowledgeCachePath: '',
            knowledgeCacheNamespace: `package/${session.releasePlatform}`,
            buildFingerprint: session.artifactSha256
          }
        }
        packageTargets.push(target)
        const knowledgeCache = await prepareKnowledgeCache({
          namespace: `package/${session.releasePlatform}`,
          buildFingerprint: session.artifactSha256,
          enabled: Boolean(readPackagedKnowledgeCacheIdentity(session.installedAppPath)),
          pipeline: readPackagedKnowledgeCacheIdentity(session.installedAppPath),
          fresh: args.freshKnowledgeCache
        })
        target.env = { ...session.env, ...knowledgeCache.env }
        target.knowledgeCache = knowledgeCache
      }
    }

    const result = await runSelection({
      ...args,
      deadlineAt,
      e2eTargets: packageTargets.map(({ id, env }) => ({ id, env }))
    })
    exitCode = result.exitCode
    for (const target of packageTargets) {
      const executed = result.e2eResults.filter((test) => test.targetId === target.id)
      const targetTests = mergeE2ETestResults(
        options.previousResults.filter((test) => test.targetId === target.id),
        executed,
        options.testCommit
      )
      const targetStatus =
        targetTests.length > 0 &&
        targetTests.every((test) => passedPackageTest(test, target.session.artifactSha256))
          ? 'passed'
          : 'failed'
      if (targetStatus !== 'passed') exitCode = exitCode || 1
      target.session.writeSummary({
        status: targetStatus,
        tests: targetTests,
        knowledgeCache: {
          knowledgeCacheEnabled: target.knowledgeCache.knowledgeCacheEnabled,
          knowledgeCachePath: target.knowledgeCache.knowledgeCachePath,
          knowledgeCacheNamespace: target.knowledgeCache.knowledgeCacheNamespace,
          buildFingerprint: target.knowledgeCache.buildFingerprint,
          ...(await readCaseKnowledgeStats(targetTests)),
          seedRoot: target.env.NCURATOR_E2E_KNOWLEDGE_SEED_ROOT || null
        }
      })
    }
  } finally {
    let cleanupFailed = false
    for (const target of packageTargets) {
      try {
        target.session.cleanup()
      } catch (error) {
        cleanupFailed = true
        process.stderr.write(
          `[package-e2e-cleanup] 清理正式包 E2E 安装失败：${error instanceof Error ? error.message : String(error)}\n`
        )
      }
    }
    if (cleanupFailed && exitCode === 0) exitCode = 1
  }

  return exitCode
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  runTestWorkflow(process.argv.slice(2))
    .then((code) => {
      process.exit(code)
    })
    .catch((error) => {
      process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
      process.exitCode = 1
    })
}
