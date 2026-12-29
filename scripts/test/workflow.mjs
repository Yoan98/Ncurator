import { casesForRequirements } from './requirement-selection.mjs'
import { readTestCaseIds } from './case-ids.mjs'
import { createWindowsLiveProxyPreflight } from '../release/shared/live-proxy-preflight.mjs'
import { readE2ESeedFixtures } from './e2e-seed-metadata.mjs'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { mkdir, readFile, readdir, rm, stat, writeFile, rename } from 'node:fs/promises'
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
import {
  captureBackendIdentity,
  readBackendManifest,
  verifyBackendSourceSnapshot,
  importLegacyBackendReport,
  importVitestBackendReport,
  planBackendResume,
  backendEnvironmentHash
} from './backend-evidence.mjs'

const ROOT = process.cwd()
const require = createRequire(import.meta.url)
const TESTS_ROOT = path.join(ROOT, 'tests')
const TEST_CASES_ROOT = path.join(TESTS_ROOT, 'case')
const OFFICE_LIVE = path.join(TEST_CASES_ROOT, 'integration', 'ai', 'human', 'live', 'office')
const WORD_ENGINE = path.join(TEST_CASES_ROOT, 'integration', 'ai', 'engine', 'word')
const OFFICE_HOLDOUT = path.join(OFFICE_LIVE, 'holdout')
const WECHAT_LIVE = 'human-computer-use-wechat-delivery-live'
const COMPUTER_USE_E2E = path.join(TEST_CASES_ROOT, 'e2e', 'workbench', 'run', 'computer-use')
const PROVIDER_MATRIX_ROOT = path.join(
  TEST_CASES_ROOT,
  'e2e',
  'workbench',
  'conversation',
  'provider-matrix'
)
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
    domain: '',
    type: '',
    suite: '',
    groups: [],
    excludeGroups: [],
    caseIds: [],
    requirements: [],
    runs: 1,
    target: 'source',
    bundles: [],
    results: [],
    backendEvidence: '',
    freshKnowledgeCache: false,
    help: false,
    unknownArgs: [],
    invalidArgs: []
  }
  const valueOptions = new Set([
    '--domain',
    '--type',
    '--suite',
    '--group',
    '--exclude-group',
    '--case',
    '--requirement',
    '--runs',
    '--target',
    '--bundle',
    '--result',
    '--integration-evidence'
  ])

  for (let index = 0; index < argv.length; index += 1) {
    const current = argv[index]
    const next = argv[index + 1]
    if (valueOptions.has(current)) {
      if (!next || next.startsWith('-')) {
        parsed.invalidArgs.push(`${current} requires a value`)
        continue
      }
      if (current === '--domain') parsed.domain = next
      if (current === '--type') parsed.type = next
      if (current === '--suite') parsed.suite = next
      if (current === '--group') parsed.groups.push(next)
      if (current === '--exclude-group') parsed.excludeGroups.push(next)
      if (current === '--case') parsed.caseIds.push(next)
      if (current === '--requirement') parsed.requirements.push(next)
      if (current === '--target') parsed.target = next
      if (current === '--bundle') parsed.bundles.push(next)
      if (current === '--result') parsed.results.push(next)
      if (current === '--integration-evidence') parsed.backendEvidence = next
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

const resolveScopeDir = (input) => {
  const parts = [TEST_CASES_ROOT]
  if (input.type) parts.push(input.type)
  if (input.domain && input.domain !== 'unit') parts.push(input.domain)
  if (input.suite) parts.push(input.suite)
  if (input.groups.length > 0) parts.push(...input.groups)
  return path.join(...parts)
}

const isE2EFile = (filePath) => path.basename(filePath).endsWith('.e2e.test.ts')
const isLiveBackendFile = (filePath) =>
  filePath.includes(`${path.sep}live${path.sep}`) && !isE2EFile(filePath)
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

const isUnitFile = (file) => file.startsWith(path.join(TEST_CASES_ROOT, 'unit') + path.sep)
const caseIdsForFile = async (file) =>
  isUnitFile(file) ? [toCaseId(file)] : readTestCaseIds(file, await readFile(file, 'utf8'))

export const findTestFiles = async (input) => {
  const scopeDir = resolveScopeDir(input)
  try {
    const scopeStat = await stat(scopeDir)
    if (!scopeStat.isDirectory()) return []
  } catch {
    return []
  }

  const allFiles = await walk(scopeDir)
  const candidates = allFiles
    .filter((filePath) => filePath.endsWith('.test.ts'))
    // A regular suite or Office run must not consume the evaluation set.
    .filter(
      (file) =>
        path.dirname(file) !== OFFICE_HOLDOUT ||
        scopeDir === OFFICE_HOLDOUT ||
        input.caseIds.includes(toCaseId(file))
    )
    // These cases interact with the signed-in desktop. Only exact case IDs opt in.
    .filter((filePath) => {
      const id = toCaseId(filePath)
      if (id !== WECHAT_LIVE && path.dirname(filePath) !== COMPUTER_USE_E2E) return true
      return input.caseIds.includes(id)
    })
    .filter((filePath) => {
      if (toCaseId(filePath) === 'remote-pairing')
        return (
          input.caseIds.includes('remote-pairing') ||
          (input.target === 'source' && Boolean(process.env.NCURATOR_ACCOUNT_E2E_FIXTURE))
        )
      if (!filePath.startsWith(path.join(TEST_CASES_ROOT, 'e2e', 'account') + path.sep)) return true
      if (toCaseId(filePath) === 'account-change-during-runs') {
        return input.caseIds.includes('account-change-during-runs')
      }
      if (input.domain === 'account' || input.caseIds.includes(toCaseId(filePath))) return true
      return input.target !== 'package' && Boolean(process.env.NCURATOR_ACCOUNT_E2E_FIXTURE)
    })
    .filter(
      (filePath) =>
        !filePath.startsWith(`${PROVIDER_MATRIX_ROOT}${path.sep}`) ||
        input.caseIds.includes(toCaseId(filePath))
    )
    .filter((filePath) => {
      if (input.excludeGroups.length === 0) return true
      const segments = path.relative(TEST_CASES_ROOT, filePath).split(path.sep)
      return !input.excludeGroups.some((group) => segments.includes(group))
    })
    .filter((filePath) => {
      if (!input.type) return true
      return input.type === 'e2e' ? isE2EFile(filePath) : !isE2EFile(filePath)
    })
  if (input.caseIds.length === 0) return candidates.sort()
  const requested = new Set(input.caseIds)
  const matches = await Promise.all(
    candidates.map(async (file) => (await caseIdsForFile(file)).some((id) => requested.has(id)))
  )
  return candidates.filter((_, index) => matches[index]).sort()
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
  const isLiveGroup = input.testFiles.some((filePath) => isLiveBackendFile(filePath))
  const env = {
    ...(isLiveGroup
      ? {
          NODE_OPTIONS: appendNodeOption(
            process.env.NODE_OPTIONS,
            `--max-old-space-size=${String(LIVE_BACKEND_NODE_OLD_SPACE_MB)}`
          )
        }
      : {}),
    ...input.env,
    LANGSMITH_TRACING: isLiveGroup && process.env.LANGSMITH_TRACING !== 'false' ? 'true' : 'false'
  }
  const caseArgs = input.testNamePattern ? ['--testNamePattern', input.testNamePattern] : []
  const commandArgs = [
    'run',
    '--config',
    input.configPath,
    ...extraArgs,
    ...caseArgs,
    ...(input.reportPath
      ? ['--reporter=default', '--reporter=json', `--outputFile=${input.reportPath}`]
      : []),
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

const backendEvidenceRuntime = () => ({
  platform: process.platform,
  arch: process.arch,
  nodeVersion: process.version,
  environmentSha256: backendEnvironmentHash(
    process.env,
    readFileSync(path.join(ROOT, '.env'), 'utf8')
  )
})

const openBackendEvidence = async (manifestPath, files) => {
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
  if (status.status !== 0 || String(status.stdout || '').trim()) {
    throw new Error('integration evidence requires a clean tracked worktree')
  }
  const absolutePath = path.resolve(manifestPath)
  const manifest = await readBackendManifest(absolutePath)
  const currentIdentity = await captureBackendIdentity({
    root: ROOT,
    runtime: backendEvidenceRuntime()
  })
  const attempts = []
  const verified = new Set()
  for (const record of manifest.attempts) {
    const snapshot = JSON.stringify(record.identity)
    if (!verified.has(snapshot)) {
      await verifyBackendSourceSnapshot({ root: ROOT, identity: record.identity })
      verified.add(snapshot)
    }
    const text = await readFile(path.resolve(path.dirname(absolutePath), record.reportPath), 'utf8')
    const input = {
      text,
      expectedSha256: record.reportSha256,
      identity: record.identity,
      expectedFiles: record.expectedFiles,
      provenance: record.provenance,
      root: ROOT,
      processExitCode: record.processExitCode
    }
    const attempt =
      record.format === 'legacy-text'
        ? importLegacyBackendReport(input)
        : record.format === 'vitest-json'
          ? importVitestBackendReport(input)
          : null
    if (!attempt) throw new Error('unsupported integration evidence report format')
    attempts.push(attempt)
  }
  const plan = () =>
    planBackendResume({
      attempts,
      currentIdentity,
      files,
      approvedSchedulingChanges: manifest.approvedSchedulingChanges || [],
      legacyEnvironmentAudits: manifest.legacyEnvironmentAudits || []
    })
  // Validate every original report and source binding before selecting anything to skip.
  plan()
  return {
    plan,
    async record(reportPath, expectedFiles, processExitCode) {
      const after = await captureBackendIdentity({ root: ROOT, runtime: backendEvidenceRuntime() })
      if (JSON.stringify(after) !== JSON.stringify(currentIdentity)) {
        throw new Error(
          'integration source or environment changed during execution; evidence not accepted'
        )
      }
      const text = await readFile(reportPath, 'utf8')
      const reportSha256 = createHash('sha256').update(text).digest('hex')
      const attempt = importVitestBackendReport({
        text,
        expectedSha256: reportSha256,
        identity: currentIdentity,
        expectedFiles,
        root: ROOT,
        processExitCode
      })
      attempts.push(attempt)
      manifest.attempts.push({
        format: 'vitest-json',
        reportPath,
        reportSha256,
        identity: currentIdentity,
        expectedFiles,
        processExitCode
      })
      manifest.coverage = plan()
      const temporary = `${absolutePath}.${randomUUID()}.tmp`
      await writeFile(temporary, `${JSON.stringify(manifest, null, 2)}\n`, { flag: 'wx' })
      await rename(temporary, absolutePath)
    },
    async reportPath() {
      const directory = `${absolutePath}.reports`
      await mkdir(directory, { recursive: true })
      return path.join(directory, `${Date.now()}-${randomUUID()}.json`)
    }
  }
}

export const partitionBackendTestFiles = async (testFiles) => {
  return {
    performanceFiles: testFiles.filter((filePath) => BACKEND_PERFORMANCE_FILES.has(filePath)),
    nonLiveFiles: testFiles.filter(
      (filePath) => !isLiveBackendFile(filePath) && !BACKEND_PERFORMANCE_FILES.has(filePath)
    ),
    liveFiles: testFiles.filter((filePath) => isLiveBackendFile(filePath))
  }
}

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

const formatScope = (input) =>
  [[input.domain, input.suite, ...input.groups].filter(Boolean).join('/'), input.type]
    .filter(Boolean)
    .join(' ')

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
        .filter(
          ({ testFile }) =>
            target.distribution !== 'international' ||
            !SERIAL_PACKAGE_ACCOUNT_CASES.includes(toCaseId(testFile))
        )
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
      configPath: task.testFile.startsWith(`${PROVIDER_MATRIX_ROOT}${path.sep}`)
        ? 'vitest.provider-matrix.config.mts'
        : configPath,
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
  if (input.caseIds.length > 0) {
    const declared = new Set((await Promise.all(selectedFiles.map(caseIdsForFile))).flat())
    const missing = input.caseIds.filter((caseId) => !declared.has(caseId))
    if (missing.length) {
      throw new Error(
        `no ${input.type === 'e2e' ? 'E2E' : input.type} cases match --case ${missing.join(', ')} within ${formatScope(input)}`
      )
    }
  }

  if (input.type !== 'e2e' || input.target !== 'package' || !input.gateCaseIds?.length)
    return { input, testFiles: selectedFiles }
  const gates = await findTestFiles({
    ...input,
    domain: '',
    suite: '',
    groups: [],
    excludeGroups: [],
    caseIds: input.gateCaseIds
  })
  const gateFiles = input.gateCaseIds.map((caseId) => {
    const file = gates.find((filePath) => toCaseId(filePath) === caseId)
    if (!file) throw new Error(`Missing required package gate file: ${caseId}`)
    return file
  })
  return {
    input: input.caseIds.length
      ? { ...input, caseIds: [...new Set([...input.caseIds, ...input.gateCaseIds])] }
      : input,
    testFiles: [...new Set([...gateFiles, ...selectedFiles])]
  }
}

const runTypeWorkflow = async (input) => {
  let testFiles = await findTestFiles(input)
  const sendingWechat = testFiles.some((file) => toCaseId(file) === WECHAT_LIVE)
  if (sendingWechat && (input.runs !== 1 || input.caseIds.length !== 1 || testFiles.length !== 1))
    throw new Error('微信真实发送只能单独执行一次，不能批量运行或重复运行。')
  if (
    sendingWechat ||
    (input.target === 'source' && testFiles.some((file) => path.dirname(file) === COMPUTER_USE_E2E))
  ) {
    const { ensureDevelopmentComputerUse } = await import('../build/computer-use/prepare.mjs')
    await ensureDevelopmentComputerUse()
  }
  if (testFiles.length === 0) {
    if (input.caseIds.length > 0) {
      throw new Error(
        `no test files match --case ${input.caseIds.join(', ')} within ${formatScope(input)}`
      )
    }
    if (input.gateCaseIds?.length && (input.domain || input.suite || input.groups.length))
      throw new Error(`no release regression tests match explicit scope: ${formatScope(input)}`)
    process.stdout.write(`[test-workflow] no tests found for ${formatScope(input)}\n`)
    return { exitCode: 0, e2eResults: [] }
  }

  const withGates = await includeReleaseGateSelection(input, testFiles)
  input = withGates.input
  testFiles = withGates.testFiles

  const nativeTarget = input.type === 'e2e' ? 'electron' : 'node'
  // Vitest matches the full suite and test title. Anchor the final case name.
  const escapedIds = input.caseIds.map((id) => id.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'))
  const testNamePattern = escapedIds.length ? `(?:^|\\s)(?:${escapedIds.join('|')})$` : ''
  let runtimeEnv = input.e2eEnv || {}
  if (testFiles.some((file) => path.dirname(file) === OFFICE_HOLDOUT))
    runtimeEnv.NCURATOR_OFFICE_HOLDOUT_RUN = '1'
  if (sendingWechat) runtimeEnv.NCURATOR_WECHAT_LIVE_RUN = WECHAT_LIVE
  let e2eTargets = input.e2eTargets || []
  if (input.type === 'e2e') {
    // The Windows sandbox must set an integrity label on its own run directory.
    // A repository on a secondary drive may grant Modify but not WRITE_OWNER.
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
    runtimeEnv = {
      ...runtimeEnv,
      NCURATOR_E2E_TEMP_ROOT: e2eTempRoot
    }
    e2eTargets = e2eTargets.map((target) => ({
      ...target,
      env: { ...target.env, NCURATOR_E2E_TEMP_ROOT: e2eTempRoot }
    }))
  }
  if (input.type === 'e2e' && input.target === 'package') {
    const nativeCode = prepareBetterSqliteNative('node')
    if (nativeCode !== 0) {
      return { exitCode: nativeCode, e2eResults: [] }
    }
  }
  if (input.type !== 'e2e' || input.target === 'source') {
    const nativeCode = prepareBetterSqliteNative(nativeTarget)
    if (nativeCode !== 0) {
      return { exitCode: nativeCode, e2eResults: [] }
    }
    const nodePtyNativeCode = prepareNodePtyNative(nativeTarget)
    if (nodePtyNativeCode !== 0) {
      return { exitCode: nodePtyNativeCode, e2eResults: [] }
    }
    const nativeBinding = resolveBetterSqliteNativeBinding(nativeTarget)
    if (!nativeBinding.ok) {
      return { exitCode: 1, e2eResults: [] }
    }
    runtimeEnv = { ...nativeBinding.env, ...runtimeEnv }
  }

  if (input.type === 'e2e' && input.target === 'source') {
    const buildCode = buildE2EApp(runtimeEnv)
    if (buildCode !== 0) {
      return { exitCode: buildCode, e2eResults: [] }
    }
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

  if (input.type === 'integration') {
    const cache = await prepareKnowledgeCache({
      namespace: 'integration',
      buildFingerprint: '',
      fresh: input.freshKnowledgeCache
    })
    runtimeEnv = {
      ...runtimeEnv,
      ...cache.env,
      NCURATOR_KNOWLEDGE_IDENTITY: JSON.stringify(await createKnowledgeCacheIdentity(ROOT))
    }
  }

  let exitCode = 0
  const e2eResults = []
  const backendEvidence = input.backendEvidence
    ? await openBackendEvidence(
        input.backendEvidence,
        testFiles.map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
      )
    : null
  for (let iteration = 0; iteration < input.runs; iteration += 1) {
    if (input.type !== 'e2e') {
      const evidencePlan = backendEvidence?.plan()
      const pending = evidencePlan ? new Set(evidencePlan.pending) : null
      if (evidencePlan) {
        process.stdout.write(
          `[integration-evidence] ${evidencePlan.reuse.length} files retained with original evidence; ${pending.size} files require execution\n`
        )
      }
      const { performanceFiles, nonLiveFiles, liveFiles } = await partitionBackendTestFiles(
        pending
          ? testFiles.filter((file) =>
              pending.has(path.relative(ROOT, file).split(path.sep).join('/'))
            )
          : testFiles
      )
      // A cold SuperDoc build replaces the shared renderer directory. Complete it
      // once before any office worker starts its timed conversation.
      if (
        nonLiveFiles.some((file) => file.startsWith(WORD_ENGINE + path.sep)) ||
        liveFiles.some((file) => file.startsWith(OFFICE_LIVE + path.sep))
      ) {
        const exitCode = await runSpawnAsync(
          process.execPath,
          ['scripts/build/superdoc-assets.mjs'],
          runtimeEnv,
          true,
          input.deadlineAt
        )
        if (exitCode !== 0) return { exitCode, e2eResults: [] }
      }
      // Unit selectors name files, whose individual test titles are independent.
      const unitFiles = testNamePattern ? nonLiveFiles.filter(isUnitFile) : []
      const groups = [
        {
          configPath: 'vitest.node.config.mts',
          testFiles: performanceFiles,
          env: runtimeEnv,
          workers: 1,
          deadlineAt: input.deadlineAt
        },
        {
          configPath: 'vitest.node.config.mts',
          testFiles: unitFiles,
          env: runtimeEnv,
          workers: BACKEND_WORKERS,
          deadlineAt: input.deadlineAt
        },
        {
          configPath: 'vitest.node.config.mts',
          testFiles: testNamePattern
            ? nonLiveFiles.filter((file) => !isUnitFile(file))
            : nonLiveFiles,
          env: runtimeEnv,
          testNamePattern,
          workers: BACKEND_WORKERS,
          deadlineAt: input.deadlineAt
        },
        {
          configPath: 'vitest.node.live.config.mts',
          testFiles: liveFiles,
          env: runtimeEnv,
          testNamePattern,
          workers: LIVE_WORKERS,
          deadlineAt: input.deadlineAt
        }
      ].filter((group) => group.testFiles.length > 0)

      for (const group of groups) {
        if (backendEvidence) group.reportPath = await backendEvidence.reportPath()
        const code = await runVitest(group)
        if (backendEvidence) {
          await backendEvidence.record(
            group.reportPath,
            group.testFiles.map((file) => path.relative(ROOT, file).split(path.sep).join('/')),
            code
          )
        }
        if (code !== 0) {
          exitCode = code
        }
      }
      if (backendEvidence && !backendEvidence.plan().complete) exitCode ||= 1
    } else {
      const runResult = await runE2ETestFilesConcurrently(
        testFiles,
        e2eTargets,
        testNamePattern,
        input.deadlineAt,
        'vitest.e2e.config.mts',
        {
          requireEvidence: Boolean(input.requirements?.length),
          gateCaseIds: input.gateCaseIds,
          previousResults: input.previousResults,
          retestFiles: input.retestFiles
        }
      )
      e2eResults.push(...runResult.results)
      if (runResult.exitCode !== 0) {
        exitCode = runResult.exitCode
      }
    }
  }

  return { exitCode, e2eResults }
}

const USAGE = `NCurator 测试 runner

用法:
  node scripts/test/workflow.mjs [选项]

选项:
  --domain <ai|knowledge|unit|account|settings|workbench>  测试域；默认全量
  --type <unit|integration|e2e>         选择单元、专项或产品场景
  --requirement <id>                    运行需求下的所有场景，可重复传入
  --suite <suite>                        过滤 suite
  --group <group>                        过滤 group，可重复传入
  --exclude-group <group>                排除 group，可重复传入
  --case <caseId>                        只执行指定 case，可重复传入
  --runs <n>                             重复执行次数，默认 1
  --target <source|package>              目标，默认 source
  --bundle <release-bundle.json>         正式包 bundle，可重复传入
  --result <path>                        bundle 结果路径，可重复传入
  --integration-evidence <path>              完整离线专项 的校验证据续跑清单
  --fresh-knowledge-cache                删除知识库缓存强制重建
  -h, --help                             显示本帮助并退出

注意:
  不带任何过滤参数会执行全量测试（含 live 真实模型调用），会消耗真实 API 额度。
  服务商矩阵按用例运行，国内正式包默认包含馆长模型必验用例。
  请使用 --domain/--suite/--case 缩小范围；未知参数会导致立即报错退出。
`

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

  const expectedTypeByDomain = {
    ai: 'integration',
    knowledge: 'integration',
    unit: 'unit',
    account: 'e2e',
    settings: 'e2e',
    workbench: 'e2e'
  }
  if (args.domain) {
    const expectedType = expectedTypeByDomain[args.domain]
    if (!expectedType) throw new Error(`unsupported --domain: ${args.domain}`)
    if (!args.type) args.type = expectedType
    if (args.type !== expectedType) {
      throw new Error(`${args.domain} 测试只允许 --type ${expectedType}`)
    }
  }
  if (args.type && !['integration', 'unit', 'e2e'].includes(args.type)) {
    throw new Error(`unsupported --type: ${args.type}`)
  }
  if (
    args.backendEvidence &&
    (args.type !== 'integration' ||
      args.domain ||
      args.suite ||
      args.groups.length ||
      args.caseIds.length ||
      args.runs !== 1 ||
      args.target !== 'source' ||
      args.excludeGroups.length !== 1 ||
      args.excludeGroups[0] !== 'live')
  ) {
    throw new Error(
      '--integration-evidence requires an unfiltered --type integration --exclude-group live run'
    )
  }

  if (!['source', 'package'].includes(args.target)) {
    throw new Error(`unsupported --target: ${args.target}`)
  }
  if (args.target === 'package' && args.type !== 'e2e') {
    throw new Error('--target package 只能与 --type e2e 一起使用')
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

  if (args.requirements.length) {
    if (
      args.type !== 'e2e' ||
      args.domain ||
      args.suite ||
      args.groups.length ||
      args.excludeGroups.length ||
      args.caseIds.length
    )
      throw new Error('--requirement 仅用于 E2E，不能混用场景或目录过滤')
    args.caseIds = casesForRequirements(args.requirements)
  } else {
    const architectureValidationCode = validateTestArchitecture()
    if (architectureValidationCode !== 0) process.exit(architectureValidationCode)
  }

  let exitCode = 0
  let packageTargets = []

  try {
    if (!args.type || args.type === 'e2e') {
      const validationCode = validateE2EContract()
      if (validationCode !== 0) process.exit(validationCode)
    }

    if (args.type === 'e2e' && args.target === 'package') {
      if (args.results.length > 0 && args.results.length !== args.bundles.length) {
        throw new Error(
          'each --bundle must have a matching --result when result paths are provided'
        )
      }
      packageTargets = []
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

    for (const type of ['unit', 'integration']) {
      if (args.type && args.type !== type) continue
      const result = await runTypeWorkflow({ ...args, type, deadlineAt })
      exitCode = result.exitCode
      if (exitCode) break
    }

    if (exitCode === 0 && (!args.type || args.type === 'e2e')) {
      const result = await runTypeWorkflow({
        ...args,
        type: 'e2e',
        domesticPackage: packageTargets.some(({ session }) => session.distribution === 'domestic'),
        e2eTargets: packageTargets.map(({ id, env, session }) => ({
          id,
          env,
          distribution: session.distribution
        })),
        deadlineAt
      })
      exitCode = result.exitCode
      for (const target of packageTargets) {
        const executed = result.e2eResults.filter((test) => test.targetId === target.id)
        const targetTests = mergeE2ETestResults(
          args.previousResults.filter((test) => test.targetId === target.id),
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
