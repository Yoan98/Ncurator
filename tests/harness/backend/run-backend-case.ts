import { randomUUID } from 'node:crypto'
import { getModelsPath } from '../../../src/main/utils/paths'
import path from 'node:path'
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import os from 'node:os'
import { archiveBackendFileArtifact, collectBackendRunArtifacts } from './artifactCollector'
import { collectMessageLogAnnotationArtifact } from './messageLogAnnotations'
import { prepareWorkspace } from '../core/workspace'
import { isolateOfficeTerminal } from './officeTerminal'
import type { BackendSeedManifest, BackendTestRuntime, TestCaseDefinition } from './test-types'
import { createRealAiHarness } from './realAiHarness'
import { loadLiveLlmConfigFromEnv } from './llmConfig'
import { collectBackendSeedArtifacts } from './seedManifest'
import { createStreamingRunLogWriter, createRunId, resolveRunArtifactsDir } from '../core/write-run-log'
import { EventCollector } from '../core/eventCollector'
import type { AiFileChangeRecord } from '../../../src/shared/types'
import {
  TEST_LOG_SCHEMA_VERSION,
  type TestDomain,
  type TestLogEvent,
  type TestRunMeta,
  type TestRunStatus
} from '../core/run-log-contract'

const buildRunScope = (input: {
  domain: TestDomain
  suite: string
  groups: readonly string[]
}): string => {
  const parts = [input.domain, input.suite]
  parts.push(...input.groups)
  return parts.join('/')
}

const buildTaskId = (input: { suite: string; groups: readonly string[]; caseId: string }): string =>
  [input.suite, ...input.groups, input.caseId].join('-')

const buildStats = (
  startedAtMs: number,
  finishedAtMs: number,
  counts: {
    steps: number
    assertions: number
    errors: number
  },
  artifactCount: number
): TestRunMeta['stats'] => ({
  durationMs: finishedAtMs - startedAtMs,
  steps: counts.steps,
  assertions: counts.assertions,
  errors: counts.errors,
  artifacts: artifactCount
})

export const runBackendCase = async <TResult>(
  definition: TestCaseDefinition<TResult>
): Promise<void> => {
  // Recovery scans the entire partner directory. Distinct databases must never
  // share that directory, even if two workers use the same partner identifier.
  const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'ncurator-ai-')))
  const userData = path.join(root, 'user-data')
  const isolateHome = definition.harnessMode === 'live' && definition.groups?.includes('office')
  const home = path.join(root, 'home')
  const tmp = path.join(root, 'tmp')
  let restoreShell: (() => void) | undefined
  const previous = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    TMPDIR: process.env.TMPDIR,
    TEMP: process.env.TEMP,
    TMP: process.env.TMP,
    NCURATOR_USER_DATA_PATH: process.env.NCURATOR_USER_DATA_PATH,
    NCURATOR_MODELS_PATH: process.env.NCURATOR_MODELS_PATH,
    NCURATOR_WORKSPACE_KNOWLEDGE_CACHE: process.env.NCURATOR_WORKSPACE_KNOWLEDGE_CACHE
  }
  try {
    await mkdir(userData)
    process.env.NCURATOR_MODELS_PATH = getModelsPath()
    process.env.NCURATOR_USER_DATA_PATH = userData
    process.env.NCURATOR_WORKSPACE_KNOWLEDGE_CACHE = definition.knowledge === 'cached' ? '1' : '0'
    if (isolateHome) {
      await Promise.all([mkdir(home), mkdir(tmp)])
      restoreShell = await isolateOfficeTerminal(root)
      Object.assign(process.env, {
        HOME: home,
        USERPROFILE: home,
        TMPDIR: tmp,
        TEMP: tmp,
        TMP: tmp
      })
    }
    await executeCase(definition, root)
  } finally {
    restoreShell?.()
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 250 })
  }
}

const executeCase = async <TResult>(
  definition: TestCaseDefinition<TResult>,
  root: string
): Promise<void> => {
  const liveConfig = definition.harnessMode === 'live' ? loadLiveLlmConfigFromEnv() : null
  const runtimeModelName = liveConfig?.model_name || definition.runtimeModelName || null
  const startedAtMs = Date.now()
  const runId = `${createRunId(startedAtMs)}-${randomUUID().slice(0, 8)}`
  const scope = buildRunScope({
    domain: definition.domain,
    suite: definition.suite,
    groups: definition.groups || []
  })
  const taskId = buildTaskId({
    suite: definition.suite,
    groups: definition.groups || [],
    caseId: definition.caseId
  })
  const logTarget = { scope, caseId: definition.caseId, runId }
  const streamingLogWriter = createStreamingRunLogWriter(logTarget)
  const artifactsDir = resolveRunArtifactsDir(logTarget)
  const workspaceRoot = path.join(root, 'workspace')
  const eventCollector = new EventCollector({
    sink: {
      flush: streamingLogWriter.flush,
      onRuntimeEvent: (event) => {
        streamingLogWriter.appendRuntimeEvent(event)
        if (event.type === 'file_artifact')
          archiveBackendFileArtifact(event, workspaceRoot, artifactsDir)
      },
      onLlmIo: (record) => {
        streamingLogWriter.appendLlmIoRecord(record)
      }
    },
    retainLlmIoRecords: false,
    llmIoPath: streamingLogWriter.paths.llmIoPath
  })
  let status: TestRunStatus = 'failed'
  let runtime: BackendTestRuntime | undefined
  let fileChangeRecords: AiFileChangeRecord[] = []
  let annotationArtifacts: Awaited<ReturnType<typeof collectMessageLogAnnotationArtifact>> = []
  const counters = {
    steps: 0,
    assertions: 0,
    errors: 0
  }

  const recordEvent = (input: Omit<TestLogEvent, 'ts'>): void => {
    const event = {
      ts: new Date().toISOString(),
      ...input
    }
    if (event.type === 'step') counters.steps += 1
    if (event.type === 'assertion') counters.assertions += 1
    if (event.type === 'error') counters.errors += 1
    streamingLogWriter.appendTimelineEvent(event)
  }

  streamingLogWriter.init({
    meta: {
      schemaVersion: TEST_LOG_SCHEMA_VERSION,
      runId,
      caseId: definition.caseId,
      scope,
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: '',
      status: 'running',
      stats: {
        durationMs: 0,
        steps: 0,
        assertions: 0,
        errors: 0,
        artifacts: 0
      },
      runtime: {
        driver: 'backend',
        target: 'node',
        modelName: runtimeModelName
      }
    }
  })

  recordEvent({
    type: 'run',
    name: 'start',
    status: 'info',
    message: `开始执行 ${scope}/${definition.caseId}`,
    data: {
      description: definition.description,
      fixtures: definition.fixtures.map((fixturePath) => path.resolve(fixturePath)),
      runMode: definition.runMode,
      knowledge: definition.knowledge || 'none'
    }
  })

  try {
    const fixtureBindings = await prepareWorkspace(workspaceRoot, definition.fixtures)
    const harness = await createRealAiHarness({
      definition: {
        ...definition,
        runtimeModelName
      },
      runId,
      taskId,
      workspaceRoot,
      runtimeRoot: path.join(root, 'runtime'),
      outputsDir: path.join(artifactsDir, 'outputs'),
      fixtureBindings,
      eventCollector,
      recordEvent
    })
    runtime = harness.runtime
    if (liveConfig) await runtime.seedLlmConfig(liveConfig)

    try {
      const result = await definition.execute(runtime)
      await streamingLogWriter.flush()
      await definition.assert(result, runtime)
      status = 'passed'
    } finally {
      try {
        fileChangeRecords = (await runtime.storageService.aiFileChange.listRecords()).items
        if (definition.messageLogAnnotationPartnerIds) {
          annotationArtifacts = await collectMessageLogAnnotationArtifact({
            scope,
            caseId: definition.caseId,
            runId,
            storageService: runtime.storageService,
            partnerIds: definition.messageLogAnnotationPartnerIds(runtime)
          })
        }
      } finally {
        await harness.dispose()
      }
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    recordEvent({
      type: 'error',
      name: 'execution-failed',
      status: 'failed',
      message: `测试失败：${message}`
    })
    throw error
  } finally {
    await streamingLogWriter.flush()
    const runArtifacts = await collectBackendRunArtifacts({
      scope,
      caseId: definition.caseId,
      runId,
      workspaceRoot,
      runtimeEventsPath: streamingLogWriter.paths.runtimeEventsPath,
      fileChangeRecords,
      outputFiles: definition.outputFiles
    })
    const emptySeedManifest: BackendSeedManifest = {
      schemaVersion: 1,
      workspaceFiles: [],
      kbDocuments: []
    }
    const seedArtifacts = runtime
      ? await collectBackendSeedArtifacts({
          scope,
          caseId: definition.caseId,
          runId,
          manifest: runtime.getSeedManifest()
        })
      : {
          artifacts: [],
          persistedManifest: emptySeedManifest
        }
    const artifacts = [...runArtifacts, ...seedArtifacts.artifacts, ...annotationArtifacts]
    recordEvent({
      type: 'run',
      name: 'end',
      status: status === 'passed' ? 'ok' : 'failed',
      message: status === 'passed' ? '本次测试执行完成' : '本次测试执行失败'
    })

    const finishedAt = new Date()
    const meta: TestRunMeta = {
      schemaVersion: TEST_LOG_SCHEMA_VERSION,
      runId,
      caseId: definition.caseId,
      scope,
      startedAt: new Date(startedAtMs).toISOString(),
      finishedAt: finishedAt.toISOString(),
      status,
      stats: buildStats(startedAtMs, finishedAt.getTime(), counters, artifacts.length),
      runtime: {
        driver: 'backend',
        target: 'node',
        modelName: runtimeModelName
      }
    }

    await streamingLogWriter.finalize({
      meta,
      artifacts,
      seedManifest: seedArtifacts.persistedManifest
    })
  }
}
