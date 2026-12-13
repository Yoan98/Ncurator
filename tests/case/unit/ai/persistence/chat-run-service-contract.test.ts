import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AIMessage } from '@langchain/core/messages'
import { getAiContextUsage } from '../../../../../src/main/services/ai/contextUsage'
import type { AiApprovalBatchRequest } from '../../../../../src/main/services/ai/types'
import { TelemetryService } from '../../../../../src/main/services/telemetry/TelemetryService'
import { ChatRunService } from '../../../../../src/main/services/ai/ChatRunService'
import { resolveHistoryFloor } from '../../../../../src/main/services/ai/human/memory/transcript'
import { AiRunService } from '../../../../../src/main/services/ai/AiRunService'
import { AiRunResourceManager } from '../../../../../src/main/services/ai/run/AiRunResourceManager'
import { createCompletedAiRunState, createContinuedAiRunState } from '../../../../../src/main/services/ai/run/state'
import { AiFileChangeService } from '../../../../../src/main/services/ai/fileChanges/AiFileChangeService'
import { DocxApplyService } from '../../../../../src/main/services/ai/human/tools/docx/review/DocxApplyService'
import { StorageService } from '../../../../../src/main/services/storage/StorageService'
import { PartnerCacheService } from '../../../../../src/main/services/assets/PartnerCacheService'
import { EmbeddingService } from '../../../../../src/main/services/vector/EmbeddingService'
import type {
  AiRunEvent,
  AiRunRecord,
  ChatMessage,
  Partner,
  PendingChatMessage
} from '../../../../../src/shared/types'

type TestService = {
  telemetry: TelemetryService
  workspaceRoot: string
  storage: StorageService
  service: ChatRunService
  events: AiRunEvent[]
}

const approvalItem = (itemId: string) => ({
  itemId,
  order: 1,
  toolName: 'terminal_run',
  command: `echo ${itemId}`,
  commandExplanation: '创建核对结果',
  reason: '需要用户确认'
})
const approvalRequest = (
  runId: string,
  batchId: string,
  signal?: AbortSignal
): AiApprovalBatchRequest => ({
  runId: `child-${batchId}`,
  taskId: `task-${batchId}`,
  batchId,
  items: [approvalItem(`item-${batchId}`)],
  abortSignal: signal,
  source: { childRunId: `child-${batchId}`, name: batchId, parentToolCallId: `delegate-${runId}` }
})

const tempRoots: string[] = []
const activeStorages: StorageService[] = []

const waitForCondition = async (
  check: () => Promise<boolean> | boolean,
  timeoutMs = 5000
): Promise<void> => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await check()) return
    if (Date.now() >= deadline) throw new Error('condition timed out')
    await new Promise<void>((resolve) => setTimeout(resolve, 20))
  }
}

const createTestService = async (options?: {
  withCache?: boolean
  autoStartRuns?: boolean
  onRunTerminal?: (run: AiRunRecord, status: 'completed' | 'failed' | 'cancelled') => void
  observeEvent?: (event: AiRunEvent) => void
  llmDriver?: ConstructorParameters<typeof ChatRunService>[0]['llmDriver']
  bindManagedModel?: ConstructorParameters<typeof ChatRunService>[0]['bindManagedModel']
}): Promise<TestService> => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ncurator-chat-run-'))
  const workspaceRoot = path.join(root, 'workspace')
  await mkdir(workspaceRoot)
  tempRoots.push(root)
  const storage = new StorageService({
    dbPath: path.join(root, 'lancedb')
  })
  await storage.initialize()
  activeStorages.push(storage)
  const aiFileChangeService = new AiFileChangeService(storage.aiFileChange)
  const docxApplyService = new DocxApplyService(aiFileChangeService)
  const embeddingService = new EmbeddingService({
    executor: {
      initialize: async () => {},
      embed: async (texts) => ({
        data: new Float32Array(texts.length * 768),
        dims: [texts.length, 768]
      })
    }
  })
  const events: AiRunEvent[] = []
  if (options?.withCache) vi.stubEnv('NCURATOR_USER_DATA_PATH', path.join(root, 'user-data'))
  const partnerCacheService = options?.withCache
    ? new PartnerCacheService({
        partners: storage.partner,
        ui: storage.workbenchUi,
        fileChanges: storage.aiFileChange,
        isPartnerBusy: (id) => service.hasActivePartnerRun(id)
      })
    : undefined
  const telemetry = new TelemetryService({ userDataPath: root, appVersion: '1.0.12', isPackaged: false })
  vi.spyOn(telemetry, 'track')
  const service = new ChatRunService({
    telemetryService: telemetry,
    partnerStore: storage.partner,
    partnerCacheService,
    chatMessageLogStore: storage.chatMessageLog,
    subagentStore: storage.subagent,
    aiRunStore: storage.aiRun,
    documentsStore: storage.documents,
    embeddingService,
    llmStore: storage.llm,
    workspaceStore: storage.workspace,
    workspaceIndexJobStore: storage.workspaceIndexJob,
    webSourceStore: storage.webSource,
    ensureEmbeddingReady: async () => await new Promise<never>(() => {}),
    docxApplyService,
    aiFileChangeService,
    runResourceManager: new AiRunResourceManager(),
    broadcastEvent: (event) => {
      events.push(event)
      options?.observeEvent?.(event)
    },
    autoStartRuns: options?.autoStartRuns ?? false,
    llmDriver: options?.llmDriver,
    bindManagedModel: options?.bindManagedModel,
    onRunTerminal: options?.onRunTerminal
  })
  return { workspaceRoot, storage, service, events, telemetry }
}

const seedPartner = async (storage: StorageService): Promise<Partner> => {
  const partner: Partner = {
    id: 'partner-1',
    name: '测试伙伴',
    avatar_shape: 'circle',
    avatar_color: 'blue',
    created_at: Date.now(),
    updated_at: Date.now(),
    last_viewed_at: Date.now(),
    pinned: false,
    pinned_at: null
  }
  await storage.partner.savePartner(partner)
  return partner
}

const seedAiTurn = async (
  storage: StorageService,
  turn: {
    runId: string
    userMessageId: string
    assistantMessageId: string
    userContent: string
    assistantContent?: string
    status?: AiRunRecord['status']
    partialAnswer?: string
    finalAnswer?: string
    artifacts?: AiRunRecord['artifacts']
    createdAt: number
    error?: string
    failureCode?: AiRunRecord['failureCode']
  }
): Promise<void> => {
  const assistantContent = turn.assistantContent ?? turn.finalAnswer ?? turn.partialAnswer ?? ''
  await storage.aiRun.saveRun({
    id: turn.runId,
    partnerId: 'partner-1',
    userMessageId: turn.userMessageId,
    assistantMessageId: turn.assistantMessageId,
    status: turn.status ?? 'completed',
    input: turn.userContent,
    partialAnswer: turn.partialAnswer ?? assistantContent,
    finalAnswer: turn.finalAnswer ?? assistantContent,
    artifacts: turn.artifacts,
    modelName: 'mock-model',
    mainModel: { configId: 'mock-config', modelName: 'mock-model' },
    preference: 'local_sources_strict',
    executionPermission: 'review',
    error: turn.error,
    failureCode: turn.failureCode,
    createdAt: turn.createdAt,
    updatedAt: turn.createdAt + 1,
    finishedAt: turn.status === 'running' ? undefined : turn.createdAt + 1
  })
}

const listPartnerMessages = async (
  service: ChatRunService,
  partnerId: string
): Promise<ChatMessage[]> => await service.listPartnerMessages(partnerId)

const submitAiRun = async (
  { storage, service }: TestService,
  executionPermission: 'review' | 'full_access' = 'review'
) => {
  await seedPartner(storage)
  const response = await service.submit({
    preference: 'local_sources_strict',
    executionPermission,
    partnerId: 'partner-1',
    contentNodes: [{ kind: 'text', text: '生成测试回答' }],
    mainModel: {
      configId: 'mock-config',
      modelName: 'mock-model'
    }
  })
  expect(response.success).toBe(true)
  expect(response.run).toBeTruthy()
  return response.run as AiRunRecord
}

afterEach(async () => {
  await Promise.all(activeStorages.splice(0).map((storage) => storage.close()))
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  vi.unstubAllEnvs()
})

describe('unit ai persistence backend', () => {
  it('child stream markers broadcast without changing the owner run or transcript', async () => {
    const { storage, service, events } = await createTestService()
    await seedPartner(storage)
    await seedAiTurn(storage, {
      runId: 'owner-stream',
      userMessageId: 'user-stream',
      assistantMessageId: 'answer-stream',
      userContent: '分头处理',
      partialAnswer: '主伙伴自己的正文',
      status: 'running',
      createdAt: 1000
    })
    const before = await storage.aiRun.getRun('owner-stream')
    await service['queueRunEvent']('owner-stream', {
      type: 'subagent_stream',
      messageId: 'public-message',
      runId: 'owner-stream',
      toolCallId: 'delegate',
      childRunId: 'child-stream',
      delta: '子任务公开文字',
      reset: true,
      streaming: true,
      createdAt: 2000
    })
    await service['queueRunEvent']('owner-stream', {
      type: 'llm_request_state',
      runId: 'owner-stream',
      callId: 'request-stream',
      requesting: false,
      createdAt: 2001
    })
    expect(await storage.aiRun.getRun('owner-stream')).toEqual(before)
    expect(await storage.chatMessageLog.list('partner-1')).toHaveLength(0)
    expect(events.map((event) => event.type)).toEqual(['subagent_stream', 'llm_request_state'])
  })

  it('keeps the real ring value during a second send and refreshes after one direct answer', async () => {
    const secondRequest = Promise.withResolvers<void>()
    const cancelledRequest = Promise.withResolvers<void>()
    let calls = 0
    const setup = await createTestService({
      autoStartRuns: true,
      llmDriver: {
        chatTools: async () => {
          calls += 1
          const call = calls
          if (call === 2) await secondRequest.promise
          if (call === 4) await cancelledRequest.promise
          return {
            message: new AIMessage('A direct answer with a known nonzero token estimate.'),
            finishReason: 'stop',
            ...(call <= 2 && { usage: { inputTokens: call === 1 ? 24_000 : 25_000, source: 'usage_metadata' } })
          }
        }
      }
    })
    const { service, storage, events } = setup
    const partnerId = 'partner-1'
    const model = { configId: 'mock-config', modelName: 'mock-model' }
    await storage.llm.save({
      id: model.configId, name: model.modelName, providerKind: 'openai-compatible',
      base_url: 'https://example.invalid', api_key: 'synthetic'
    })
    await seedPartner(storage)
    await storage.workbenchUi.savePartnerState(partnerId, {
      version: 1,
      composer: {
        aiPreference: 'local_sources_strict', executionPermission: 'review',
        modelSelection: { mainModel: model },
        draft: { input: '', contentNodes: [], selectedReferences: [], attachments: [], assetBucketId: null }
      },
      panel: { tabs: [], activeTabId: null, collapsed: true, fallbackState: { kind: 'empty', title: '', description: '' } }
    })
    const readRing = () => getAiContextUsage({
      partnerId, chatMessageLogStore: storage.chatMessageLog, workbenchUiStore: storage.workbenchUi,
      sample: service.getContextUsageSample(partnerId)
    })
    const waitForCompletion = async (runId: string) => {
      await waitForCondition(() => events.some(event => event.type === 'run_completed' && event.runId === runId))
    }
    const submit = (text: string) => service.submit({
      partnerId, preference: 'local_sources_strict', executionPermission: 'review',
      contentNodes: [{ kind: 'text', text }], mainModel: model
    })
    const first = await submit('第一条')
    expect(first.success).toBe(true)
    await waitForCompletion(first.run!.id)
    const before = await readRing()
    expect(before.usedContextTokens).toBeGreaterThan(24_000)
    expect(before.basis).toBe('usage_plus_delta')

    const second = await submit('第二条')
    expect(second.success).toBe(true)
    try {
      await waitForCondition(() => calls === 2)
      const earlier = events.find(event => event.type === 'context_budget_evaluated' && event.runId === second.run?.id)
      expect(earlier?.type === 'context_budget_evaluated' && earlier.snapshot.basis).toBe('initial')
      if (earlier?.type === 'context_budget_evaluated') {
        expect(earlier.snapshot.budgetTokens).toBeLessThan(before.usedContextTokens)
      }
      expect((await readRing()).usedContextTokens).toBe(before.usedContextTokens)
    } finally {
      secondRequest.resolve()
    }
    await waitForCompletion(second.run!.id)
    const after = await readRing()
    expect(after.usedContextTokens).toBeGreaterThan(25_000)
    expect(after.basis).toBe('usage_plus_delta')
    expect(calls).toBe(2)

    const noUsage = await submit('第三条不返回 usage')
    expect(noUsage.success).toBe(true)
    await waitForCompletion(noUsage.run!.id)
    expect((await readRing()).usedContextTokens).toBe(after.usedContextTokens)

    const cancelled = await submit('第四条取消')
    expect(cancelled.success).toBe(true)
    try {
      await waitForCondition(() => calls === 4)
      expect((await service.cancelRun(cancelled.run!.id)).success).toBe(true)
    } finally {
      cancelledRequest.resolve()
    }
    await waitForCondition(() => events.some(event =>
      event.type === 'run_cancelled' && event.runId === cancelled.run!.id
    ))
    expect((await readRing()).usedContextTokens).toBe(after.usedContextTokens)

    const retracted = await service.retractLatestTurn({
      partnerId, userMessageId: cancelled.run!.userMessageId!
    })
    expect(retracted.success).toBe(true)
    expect((await readRing()).basis).toBe('estimate')
  })

  it('chat-submit-ai-creates-placeholder-and-run', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)

    const messages = await listPartnerMessages(setup.service, 'partner-1')
    const storedRun = await setup.storage.aiRun.getRun(run.id)

    expect(messages.map((message) => message.role)).toEqual(['user', 'assistant'])
    expect(messages[1].content).toBe('')
    expect(storedRun?.status).toBe('running')
    expect(storedRun?.assistantMessageId).toBe(messages[1].id)
    expect(run.preference).toBe('local_sources_strict')
    expect(run.executionPermission).toBe('review')
    expect(storedRun?.executionPermission).toBe('review')
  })

  it('queues-running-messages-and-starts-one-fifo-continuation', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const submitQueued = async (input: string) =>
      await setup.service.submit({
        partnerId: 'partner-1',
        contentNodes: [{ kind: 'text', text: input }],
        preference: 'local_sources_strict',
        executionPermission: 'review',
        mainModel: { configId: 'mock-config', modelName: 'mock-model' }
      })

    const first = await submitQueued('第一条追加消息')
    run.status = 'continued'
    await setup.storage.aiRun.saveRun(run)
    const second = await submitQueued('第二条追加消息')
    const third = await submitQueued('第三条追加消息')
    expect(first).toMatchObject({ success: true, queued: true, userMessage: { pending: true } })
    expect(second).toMatchObject({ success: true, queued: true, userMessage: { pending: true } })
    expect(third).toMatchObject({ success: true, queued: true, userMessage: { pending: true } })
    expect(first.run).toBeUndefined()
    expect(first.assistantMessage).toBeUndefined()
    expect(first.userMessage?.timestamp).toBeLessThan(second.userMessage?.timestamp ?? 0)

    await setup.service['queueRunEvent'](run.id, {
      type: 'answer_completed',
      runId: run.id,
      text: '第一轮已完成。'
    })
    await setup.service['queueRunEvent'](run.id, {
      type: 'run_completed',
      runId: run.id
    })

    const snapshot = await setup.service.getPartnerSnapshot('partner-1')
    const messages = snapshot.messages.filter((item) => item.role === 'user')
    const firstQueuedMessage = first.userMessage
    const secondQueuedMessage = second.userMessage
    const thirdQueuedMessage = third.userMessage
    const firstQueuedContextRun = firstQueuedMessage
      ? await setup.storage.aiRun.getRun(`context-${firstQueuedMessage.id}`)
      : null
    const log = firstQueuedMessage ? await setup.storage.chatMessageLog.list('partner-1') : []
    const firstQueuedLog = log.find((record) => record.runId === firstQueuedContextRun?.id)
    const secondQueuedContextRun = secondQueuedMessage
      ? await setup.storage.aiRun.getRun(`context-${secondQueuedMessage.id}`)
      : null
    const secondQueuedLog = log.find((record) => record.runId === secondQueuedContextRun?.id)

    expect(messages.map((item) => item.content)).toEqual([
      '生成测试回答',
      '第一条追加消息',
      '第二条追加消息',
      '第三条追加消息'
    ])
    expect(messages.slice(1).every((item) => item.pending !== true)).toBe(true)
    expect(firstQueuedContextRun?.status).toBe('context_only')
    expect(firstQueuedLog?.entry).toMatchObject({
      kind: 'user',
      messageId: firstQueuedMessage?.id,
      input: '第一条追加消息'
    })
    expect(secondQueuedLog?.entry).toMatchObject({
      kind: 'user',
      messageId: secondQueuedMessage?.id,
      input: '第二条追加消息'
    })
    expect(firstQueuedLog?.seq).toBeLessThan(secondQueuedLog?.seq ?? 0)
    expect(snapshot.activeRuns.map((item) => item.run.input)).toEqual(['第三条追加消息'])
    expect(snapshot.activeRuns[0]?.run.userMessageId).toBe(thirdQueuedMessage?.id)
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingMessages).toEqual([])
  })

  it('accepts only valid material without prose during a run and preserves it through handoff', async () => {
    const setup = await createTestService()
    const { service, storage, workspaceRoot } = setup
    const name = 'handoff.txt'
    const filePath = path.join(workspaceRoot, name)
    await writeFile(filePath, 'Follow-up material')
    await storage.workspace.saveWorkspace({
      id: 'workspace-1',
      root_path: workspaceRoot,
      created_at: Date.now(),
      updated_at: Date.now()
    })
    const base = {
      partnerId: 'partner-1',
      mainModel: { configId: 'mock-config', modelName: 'mock-model' }
    }
    const attachment = {
      id: 'file-1',
      kind: 'file' as const,
      name,
      path: filePath,
      status: 'ready' as const
    }
    const reference = {
      kind: 'file' as const,
      workspaceId: 'workspace-1',
      nodeId: 'ref-1',
      name,
      relativePath: name,
      absolutePath: filePath,
      kbAvailability: 'not_indexed' as const,
      kbDocumentIds: []
    }
    const fileOnly = { ...base, contentNodes: [], attachments: [attachment] }
    const refOnly = { ...base, contentNodes: [{ kind: 'reference' as const, reference }] }
    await seedPartner(storage)
    for (const request of [fileOnly, refOnly]) {
      expect(await service.submit(request)).toMatchObject({ success: false })
    }
    expect((await service.getPartnerSnapshot(base.partnerId)).messages).toEqual([])

    const run = await submitAiRun(setup)
    for (const request of [
      { ...base, contentNodes: [] },
      { ...base, contentNodes: [{ kind: 'text' as const, text: ' \n\u200b' }] },
      { ...fileOnly, attachments: [{ ...attachment, status: 'failed' as const }] },
      { ...fileOnly, attachments: [{ ...attachment, status: 'processing' as const }] },
      { ...fileOnly, attachments: [{ ...attachment, path: ' ' }] },
      { ...fileOnly, mainModel: undefined },
      {
        ...base,
        contentNodes: [
          {
            kind: 'reference' as const,
            reference: { ...reference, absolutePath: filePath + '.gone' }
          }
        ]
      }
    ]) {
      expect(await service.submit(request)).toMatchObject({ success: false })
    }
    expect((await storage.aiRun.getRun(run.id))?.pendingMessages ?? []).toEqual([])

    const ref = await service.submit(refOnly)
    const file = await service.submit(fileOnly)
    expect(ref).toMatchObject({
      success: true,
      queued: true,
      userMessage: { selectedReferences: [reference], pending: true }
    })
    expect(file).toMatchObject({
      success: true,
      queued: true,
      userMessage: { content: '', attachments: [attachment], pending: true }
    })
    expect((await storage.aiRun.getRun(run.id))?.pendingMessages).toMatchObject([
      { selectedReferences: [reference] },
      { input: '', contentNodes: [], attachments: [attachment] }
    ])
    await service['queueRunEvent'](run.id, {
      type: 'run_completed',
      runId: run.id
    })
    const snapshot = await service.getPartnerSnapshot(base.partnerId)
    expect(snapshot.activeRuns.map(({ run }) => run)).toMatchObject([
      { userMessageId: file.userMessage?.id, input: '', attachments: [attachment] }
    ])
    const users = snapshot.messages.filter((item) => item.role === 'user')
    expect(users.slice(1)).toMatchObject([
      {
        id: ref.userMessage?.id,
        contentNodes: refOnly.contentNodes,
        selectedReferences: [reference]
      },
      { id: file.userMessage?.id, content: '', attachments: [attachment] }
    ])
    expect(users.every((item) => !item.pending)).toBe(true)
    const entries = (await storage.chatMessageLog.list(base.partnerId))
      .map(({ entry }) => entry)
      .filter((entry) => entry.kind === 'user')
    expect(entries.slice(1)).toMatchObject([
      { content: expect.stringContaining(filePath), context: { selectedReferences: [reference] } },
      {
        input: '',
        content: expect.stringContaining(filePath),
        context: { attachments: [attachment] }
      }
    ])
    expect((await storage.aiRun.listLatestUserInputs()).get(base.partnerId)?.preview).toBe(name)
  })

  it('waits for an in-flight queued submission before finalizing the run', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const workspaceStore = setup.storage.workspace
    const listWorkspaces = workspaceStore.listWorkspaces.bind(workspaceStore)
    let releaseValidation: () => void = () => {}
    let markValidationStarted: () => void = () => {}
    const validationGate = new Promise<void>((resolve) => {
      releaseValidation = resolve
    })
    const validationStarted = new Promise<void>((resolve) => {
      markValidationStarted = resolve
    })
    workspaceStore.listWorkspaces = async () => {
      markValidationStarted()
      await validationGate
      return await listWorkspaces()
    }

    const service = setup.service
    const submission = setup.service.submit({
      partnerId: 'partner-1',
      contentNodes: [{ kind: 'text', text: '校验期间到达的追加消息' }],
      preference: 'default',
      executionPermission: 'review',
      mainModel: { configId: 'mock-config', modelName: 'mock-model' }
    })
    let terminalFinished = false
    const terminal = service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
      .then(() => {
        terminalFinished = true
      })

    try {
      await validationStarted
      await waitForCondition(() => service['activeRuns'].get(run.id)?.finalizing === true)
      expect(terminalFinished).toBe(false)
      releaseValidation()

      const queued = await submission
      await terminal
      const snapshot = await setup.service.getPartnerSnapshot('partner-1')

      expect(queued).toMatchObject({
        success: true,
        queued: true,
        userMessage: { content: '校验期间到达的追加消息', pending: true }
      })
      expect(snapshot.activeRuns.map((item) => item.run.input)).toEqual(['校验期间到达的追加消息'])
      expect((await setup.storage.aiRun.getRun(run.id))?.pendingMessages).toEqual([])
    } finally {
      releaseValidation()
    }
  })

  it('stopped-run-parks-queued-messages-without-starting-ai', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const queued = await setup.service.submit({
      partnerId: 'partner-1',
      contentNodes: [{ kind: 'text', text: '停止后保留为普通消息' }],
      preference: 'default',
      executionPermission: 'review',
      mainModel: { configId: 'mock-config', modelName: 'mock-model' }
    })
    expect(queued).toMatchObject({ success: true, queued: true, userMessage: { pending: true } })

    await setup.service.cancelRun(run.id)
    await setup.service['queueRunEvent'](run.id, {
      type: 'run_cancelled',
      runId: run.id
    })

    const snapshot = await setup.service.getPartnerSnapshot('partner-1')
    const queuedMessage = snapshot.messages.find((item) => item.content === '停止后保留为普通消息')
    expect(queuedMessage?.role).toBe('user')
    expect(queuedMessage?.pending).toBeUndefined()
    expect(snapshot.activeRuns).toHaveLength(0)
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingMessages).toEqual([])
    expect(
      (await setup.storage.aiRun.listRunsByPartner('partner-1')).some(
        (item) => item.id === `queued-${queued.userMessage?.id}`
      )
    ).toBe(false)
  })

  it('stops only the ended session and preserves custom work and locally submitted text', async () => {
    const first = new AbortController()
    const second = new AbortController()
    let session = first.signal
    const setup = await createTestService({
      bindManagedModel: ({ configId, modelName }) => ({
        session,
        modelConfig: { id: configId, name: modelName, model_name: modelName,
          providerKind: 'openai-compatible', base_url: 'https://example.invalid', api_key: 'synthetic' }
      })
    })
    const partner = await seedPartner(setup.storage)
    for (const id of ['managed-first', 'managed-second', 'free-run']) {
      await setup.storage.partner.savePartner({ ...partner, id, name: id })
    }
    const submit = (partnerId: string, configId: string, prompt: string) => setup.service.submit({
      partnerId, mainModel: { configId, modelName: 'model' }, contentNodes: [{ kind: 'text', text: prompt }]
    })
    const custom = (await submit(partner.id, 'custom', '自定义当前任务')).run!
    const free = (await submit('free-run', 'free:synthetic', '免费当前任务')).run!
    const a = (await submit('managed-first', 'managed:1', '旧会话任务')).run!
    const queued = await submit(partner.id, 'managed:1', '未执行的旧会话追加消息')
    expect(queued.queued).toBe(true)
    session = second.signal
    const b = (await submit('managed-second', 'managed:1', '新会话任务')).run!
    const retained = await submit(partner.id, 'custom', '保留的自定义追加消息')
    expect(retained.queued).toBe(true)
    expect(setup.service.hasManagedSessionWork(first.signal)).toBe(true)

    const service = setup.service
    const awaiting = service['requestApprovalBatch'](a.id, approvalRequest(a.id, 'first'))
    await waitForCondition(async () => (await setup.storage.aiRun.getRun(a.id))?.status === 'waiting_approval')
    first.abort()
    await setup.service.stopManagedSession(first.signal)
    expect(await awaiting).toMatchObject({ accepted: false })
    await service['queueRunEvent'](a.id, { type: 'run_completed', runId: a.id })
    expect((await setup.storage.aiRun.getRun(a.id))?.status).toBe('cancelled')
    for (const run of [free, b, custom]) {
      expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('running')
    }
    expect(setup.service.hasManagedSessionWork(first.signal)).toBe(false)
    expect(setup.service.hasManagedSessionWork(second.signal)).toBe(true)
    const snapshot = await setup.service.getPartnerSnapshot(partner.id)
    expect(snapshot.messages.find(message => message.id === queued.userMessage?.id)).toMatchObject({
      content: '未执行的旧会话追加消息'
    })
    expect((await setup.storage.chatMessageLog.listForModel(partner.id))
      .some(record => record.entry.kind === 'user' && record.entry.messageId === queued.userMessage?.id)).toBe(false)
    await service['queueRunEvent'](custom.id, { type: 'run_completed', runId: custom.id })
    expect((await setup.service.getPartnerSnapshot(partner.id)).activeRuns.map(item => item.run.id))
      .toEqual(['queued-' + retained.userMessage!.id])
  })

  it('resumes a custom task when its queued managed continuation loses its session during handoff', async () => {
    const session = new AbortController()
    const setup = await createTestService({ autoStartRuns: true, bindManagedModel: ({ configId, modelName }) => ({
      session: session.signal,
      modelConfig: { id: configId, name: modelName, model_name: modelName,
        providerKind: 'openai-compatible', base_url: 'https://example.invalid', api_key: 'synthetic' }
    }) })
    const executionStarted = Promise.withResolvers<void>()
    const yielded = Promise.withResolvers<void>()
    const execute = vi.spyOn(AiRunService.getInstance(), 'run').mockImplementationOnce(async (payload, deps) => {
      executionStarted.resolve()
      await yielded.promise
      expect(deps.hasPendingUserMessages?.()).toBe(true)
      session.abort()
      await setup.service.stopManagedSession(session.signal)
      return createContinuedAiRunState({ runId: payload.runId, partnerId: payload.partnerId, input: payload.input, finalArtifacts: [] })
    }).mockImplementationOnce(async (payload, deps) => {
      expect(deps.hasPendingUserMessages?.()).toBe(false)
      return createCompletedAiRunState({ runId: payload.runId, partnerId: payload.partnerId, input: payload.input,
        finalDeliveryMarkdown: '原任务已继续完成', finalArtifacts: [] })
    })
    try {
      const run = await submitAiRun(setup)
      await executionStarted.promise
      const queued = await setup.service.submit({
        partnerId: run.partnerId, mainModel: { configId: 'managed:1', modelName: '测试模型' },
        contentNodes: [{ kind: 'text', text: '不执行这条馆长消息' }]
      })
      expect(queued.queued).toBe(true)
      yielded.resolve()
      await waitForCondition(async () => (await setup.storage.aiRun.getRun(run.id))?.status === 'completed')
      expect(execute.mock.calls.map(([payload]) => payload.runId)).toEqual([run.id, run.id])
      expect((await setup.storage.aiRun.getRun(run.id))?.finalAnswer).toBe('原任务已继续完成')
    } finally {
      yielded.resolve()
      execute.mockRestore()
    }
  })

  it('seals submissions during review generation and keeps queued continuations open', async () => {
    const setup = await createTestService(),
      run = await submitAiRun(setup)
    const internals = setup.service
    expect(await internals['prepareFileChangeFinalization'](run.id, true)).toBe(true)
    const payload = {
      partnerId: 'partner-1',
      contentNodes: [{ kind: 'text' as const, text: 'late message' }],
      mainModel: { configId: 'mock-config', modelName: 'mock-model' }
    }
    expect((await setup.service.submit(payload)).success).toBe(false)
    await internals['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })

    const nextSetup = await createTestService(),
      next = await submitAiRun(nextSetup)
    const nextInternals = nextSetup.service
    expect((await nextSetup.service.submit(payload)).queued).toBe(true)
    expect(await nextInternals['prepareFileChangeFinalization'](next.id, true)).toBe(false)
    expect(
      (
        await nextSetup.service.submit({
          ...payload,
          contentNodes: [{ kind: 'text', text: 'queued again' }]
        })
      ).queued
    ).toBe(true)
    expect(await nextInternals['prepareFileChangeFinalization'](next.id, false)).toBe(true)
    expect((await nextSetup.service.submit(payload)).success).toBe(false)
  })

  it('persists recovered review artifacts before marking an interrupted owner run failed', async () => {
    const setup = await createTestService()
    vi.stubEnv('NCURATOR_USER_DATA_PATH', path.join(setup.workspaceRoot, 'userData'))
    try {
      await seedPartner(setup.storage)
      await seedAiTurn(setup.storage, {
        runId: 'interrupted-owner',
        userMessageId: 'user',
        assistantMessageId: 'answer',
        userContent: 'edit',
        status: 'running',
        createdAt: Date.now()
      })
      const source = path.join(setup.workspaceRoot, 'text.txt')
      await writeFile(source, 'A')
      const files = new AiFileChangeService(setup.storage.aiFileChange)
      const saved = await files.sessions.write('partner-1', 'interrupted-owner', {
        sourcePath: source,
        capability: 'text_file',
        buffer: Buffer.from('B')
      })
      await writeFile(source, 'C')
      await setup.service.failInterruptedRuns()
      const owner = await setup.storage.aiRun.getRun('interrupted-owner')
      expect(owner?.status).toBe('failed')
      expect(owner?.artifacts?.some((artifact) => artifact.applyId === saved.record.id)).toBe(true)
      const record = (await files.getRecord({ changeId: saved.record.id })).record!
      expect(JSON.parse(await readFile(record.previewPath!, 'utf8'))).toEqual({
        version: 4,
        before: 'A',
        after: 'B'
      })
      expect(await readFile(source, 'utf8')).toBe('C')
      await expect(
        access(
          (await files.sessions.read('partner-1', 'interrupted-owner', source))?.workingPath ||
            path.join(setup.workspaceRoot, 'missing')
        )
      ).rejects.toThrow()
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('interrupted-yielded-run-parks-queued-messages-without-starting-ai', async () => {
    const setup = await createTestService()
    await seedPartner(setup.storage)
    const createdAt = Date.now()
    const queuedMessage: PendingChatMessage = {
      id: 'queued-message-1',
      input: '应用中断后只保留消息，不自动续跑',
      preference: 'default',
      executionPermission: 'review',
      mainModel: { configId: 'mock-config', modelName: 'mock-model' },
      selectedReferences: [],
      attachments: [],
      workspaceRoots: [setup.workspaceRoot],
      createdAt: createdAt + 1
    }
    await setup.storage.aiRun.saveRun({
      id: 'interrupted-run',
      partnerId: 'partner-1',
      userMessageId: 'original-user',
      assistantMessageId: 'original-assistant',
      status: 'continued',
      input: '原始请求',
      selectedReferences: [],
      attachments: [],
      mainModel: { configId: 'mock-config', modelName: 'mock-model' },
      modelName: 'mock-model',
      preference: 'default',
      executionPermission: 'review',
      partialAnswer: '',
      artifacts: [],
      pendingMessages: [queuedMessage, { ...queuedMessage, id: 'queued-managed-message',
        input: '重启后只显示的馆长消息', createdAt: createdAt + 2,
        mainModel: { configId: 'managed:1', modelName: '测试模型' } }],
      createdAt,
      updatedAt: createdAt
    })

    await setup.service.failInterruptedRuns()

    const recoveredRun = await setup.storage.aiRun.getRun('interrupted-run')
    const contextRun = await setup.storage.aiRun.getRun(`context-${queuedMessage.id}`)
    const messages = await setup.service.listPartnerMessages('partner-1')
    expect(recoveredRun?.status).toBe('failed')
    expect(recoveredRun?.pendingMessages).toEqual([])
    expect(contextRun?.status).toBe('context_only')
    expect(messages.filter((item) => item.role === 'user').map((item) => item.content)).toEqual([
      '原始请求',
      queuedMessage.input,
      '重启后只显示的馆长消息'
    ])
    const modelHistory = await setup.storage.chatMessageLog.listForModel('partner-1')
    expect(
      modelHistory.flatMap(({ entry }) => (entry.kind === 'user' ? [entry.input] : []))
    ).toEqual([queuedMessage.input])
    expect(
      (await setup.storage.aiRun.listRunsByPartner('partner-1')).some((item) =>
        item.id.startsWith('queued-')
      )
    ).toBe(false)
  })

  it('full-access-run-skips-approval-event-and-returns-approve-decisions', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup, 'full_access')
    const service = setup.service

    const result = await service['requestApprovalBatch'](run.id, {
      runId: run.id,
      taskId: 'task-1',
      batchId: 'batch-1',
      items: [approvalItem('item-1')]
    })

    expect(result).toEqual({
      accepted: true,
      decisions: [{ itemId: 'item-1', action: 'approve' }]
    })
    expect(setup.events.some((event) => event.type === 'approval_batch_required')).toBe(false)
    const storedRun = await setup.storage.aiRun.getRun(run.id)
    expect(storedRun?.executionPermission).toBe('full_access')
    expect(storedRun?.status).toBe('running')
  })

  it('review-run-keeps-approval-event-and-waiting-state', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    const approvalPromise = service['requestApprovalBatch'](run.id, {
      runId: run.id,
      taskId: 'task-1',
      batchId: 'batch-1',
      items: [approvalItem('item-1')]
    })

    await waitForCondition(() =>
      setup.events.some((event) => event.type === 'approval_batch_required')
    )
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('waiting_approval')
    await setup.service.decideApprovalBatch({
      runId: run.id,
      batchId: 'batch-1',
      decisions: [{ itemId: 'item-1', action: 'approve' }]
    })
    await expect(approvalPromise).resolves.toMatchObject({ accepted: true })
  })

  it('does-not-register-new-approval-waiters-for-a-finished-executor', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    await expect(
      service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'expired'))
    ).resolves.toMatchObject({ accepted: false })
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('completed')
    expect(setup.events.some((event) => event.type === 'approval_batch_required')).toBe(false)
  })

  it('approval-fifo-commits-decision-log-and-next-source-before-waking-executor', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    const first = service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'first'))
    const second = service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'second'))
    await waitForCondition(() =>
      setup.events.some((event) => event.type === 'approval_batch_required')
    )
    expect(setup.events.filter((event) => event.type === 'approval_batch_required')).toHaveLength(1)
    const required = setup.events.find((event) => event.type === 'approval_batch_required')!
    expect(required).toMatchObject({ source: { childRunId: 'child-first', name: 'first' } })
    await service['queueRunEvent'](run.id, {
      type: 'subagent_updated',
      runId: run.id,
      createdAt: Date.now(),
      update: {
        toolCallId: 'delegate',
        agentId: 'agent-other',
        childRunId: 'other',
        name: '其他',
        task: '独立任务',
        status: 'running'
      }
    })
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('waiting_approval')
    const response = await setup.service.decideApprovalBatch({
      runId: run.id,
      batchId: 'first',
      decisions: [{ itemId: 'item-first', action: 'approve' }]
    })
    expect(response.success).toBe(true)
    await expect(first).resolves.toMatchObject({
      accepted: true,
      decisions: [{ action: 'approve' }]
    })
    const stored = await setup.storage.aiRun.getRun(run.id)
    expect(stored).toMatchObject({
      status: 'waiting_approval',
      pendingApproval: { batchId: 'second', source: { childRunId: 'child-second' } }
    })
    expect(stored?.pendingInteraction).toMatchObject({ source: { childRunId: 'child-second' } })
    const logs = await setup.storage.chatMessageLog.listByRun(run.id)
    expect(
      logs.find(
        (record) =>
          record.entry.kind === 'annotation' && record.entry.eventType === 'approval_decided'
      )?.entry
    ).toMatchObject({ payload: { batchId: 'first', source: { name: 'first' } } })
    expect(
      (await setup.service.getPartnerSnapshot('partner-1')).activeRuns[0].pendingApproval
    ).toMatchObject({ source: { childRunId: 'child-second' } })
    expect(
      (
        await setup.service.decideApprovalBatch({
          runId: run.id,
          batchId: 'first',
          decisions: [{ itemId: 'item-first', action: 'approve' }]
        })
      ).success
    ).toBe(false)
    expect(
      (
        await setup.service.decideApprovalBatch({
          runId: run.id,
          batchId: 'second',
          decisions: [{ itemId: 'item-first', action: 'approve' }]
        })
      ).success
    ).toBe(false)
    expect(
      (
        await setup.service.decideApprovalBatch({
          runId: run.id,
          batchId: 'second',
          decisions: [{ itemId: 'item-second', action: 'guide', message: '改为只读取' }]
        })
      ).success
    ).toBe(true)
    await expect(second).resolves.toMatchObject({
      accepted: true,
      decisions: [{ action: 'guide' }]
    })
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingApproval).toBeUndefined()
  })

  it('approval-failed-transaction-retains-card-and-waiter-for-retry', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    let woke = false
    const first = service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'retry'))
      .then((value) => {
        woke = true
        return value
      })
    await waitForCondition(() =>
      setup.events.some((event) => event.type === 'approval_batch_required')
    )
    // Inject a real SQLite constraint failure inside the decision transaction.
    const sqlite = (
      setup.storage.aiRun as object as {
        sqlite: import('../../../../../src/main/services/storage/sqlite/SqliteCore').SqliteCore
      }
    ).sqlite
    sqlite
      .prepare(
        `CREATE TRIGGER fail_approval_decision BEFORE UPDATE ON ai_run BEGIN SELECT RAISE(ABORT, 'approval write failed'); END`
      )
      .run()
    const decision = {
      runId: run.id,
      batchId: 'retry',
      decisions: [{ itemId: 'item-retry', action: 'approve' as const }]
    }
    expect((await setup.service.decideApprovalBatch(decision)).success).toBe(false)
    expect(woke).toBe(false)
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingApproval?.batchId).toBe('retry')
    expect(
      (await setup.storage.chatMessageLog.listByRun(run.id)).some(
        (record) =>
          record.entry.kind === 'annotation' && record.entry.eventType === 'approval_decided'
      )
    ).toBe(false)
    sqlite.prepare('DROP TRIGGER fail_approval_decision').run()
    expect((await setup.service.decideApprovalBatch(decision)).success).toBe(true)
    await expect(first).resolves.toMatchObject({ accepted: true })
  })

  it('approval-rejects-a-persisted-source-that-no-longer-matches-executor', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const internal = setup.service
    const waiting = internal['requestApprovalBatch'](run.id, approvalRequest(run.id, 'source'))
    await waitForCondition(() =>
      setup.events.some((event) => event.type === 'approval_batch_required')
    )
    const saved = (await setup.storage.aiRun.getRun(run.id))!
    await setup.storage.aiRun.saveRun({
      ...saved,
      pendingApproval: {
        ...saved.pendingApproval!,
        source: { ...saved.pendingApproval!.source!, childRunId: 'wrong-executor' }
      }
    })
    expect(
      (
        await setup.service.decideApprovalBatch({
          runId: run.id,
          batchId: 'source',
          decisions: [{ itemId: 'item-source', action: 'approve' }]
        })
      ).success
    ).toBe(false)
    await setup.service.cancelRun(run.id)
    await expect(waiting).resolves.toMatchObject({ accepted: false })
  })

  it('approval-question-order-cancellation-and-registration-races', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    const question = service['requestUserQuestion'](run.id, {
      taskId: 'question-task',
      interactionId: 'question',
      toolCallId: 'question-tool',
      questions: [
        {
          id: 'q',
          question: '选择输入',
          multiSelect: false,
          options: [{ id: 'a', label: '选项', description: '使用此输入' }]
        }
      ]
    })
    const hiddenController = new AbortController()
    const hidden = service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'hidden-behind-question', hiddenController.signal)
    )
    await waitForCondition(
      async () => (await setup.storage.aiRun.getRun(run.id))?.status === 'waiting_approval'
    )
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingInteraction?.kind).toBe('question')
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingApproval).toBeUndefined()
    hiddenController.abort()
    await expect(hidden).resolves.toMatchObject({ accepted: false })
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('waiting_human')
    const controller = new AbortController()
    const first = service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'cancel', controller.signal)
    )
    const second = service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'next'))
    await waitForCondition(
      async () => (await setup.storage.aiRun.getRun(run.id))?.status === 'waiting_approval'
    )
    expect(setup.events.some((event) => event.type === 'approval_batch_required')).toBe(false)
    expect(
      (
        await setup.service.submitHumanInteraction({
          runId: run.id,
          interactionId: 'question',
          answers: { answers: [{ questionId: 'q', selectedOptionIds: ['a'] }] }
        })
      ).success
    ).toBe(true)
    await question
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingApproval?.batchId).toBe('cancel')
    controller.abort()
    await expect(first).resolves.toMatchObject({ accepted: false })
    await waitForCondition(
      async () => (await setup.storage.aiRun.getRun(run.id))?.pendingApproval?.batchId === 'next'
    )
    const immediatelyCancelled = new AbortController()
    const third = service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'race', immediatelyCancelled.signal)
    )
    immediatelyCancelled.abort()
    await expect(third).resolves.toMatchObject({ accepted: false })
    expect(
      setup.events.some(
        (event) => event.type === 'approval_batch_required' && event.batchId === 'race'
      )
    ).toBe(false)
    expect((await setup.service.cancelRun(run.id)).success).toBe(true)
    await expect(second).resolves.toMatchObject({ accepted: false })
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingApproval).toBeUndefined()
    expect(
      (
        await setup.service.decideApprovalBatch({
          runId: run.id,
          batchId: 'next',
          decisions: [{ itemId: 'item-next', action: 'approve' }]
        })
      ).success
    ).toBe(false)
  })

  it('accepts-an-immediate-decision-from-the-approval-publication-callback', async () => {
    let submitted: ReturnType<ChatRunService['decideApprovalBatch']> | undefined
    const setup = await createTestService({
      observeEvent: (event) => {
        if (event.type !== 'approval_batch_required') return
        submitted = setup.service.decideApprovalBatch({
          runId: event.runId,
          batchId: event.batchId,
          decisions: event.items.map((item) => ({ itemId: item.itemId, action: 'approve' }))
        })
      }
    })
    const run = await submitAiRun(setup)
    const waiting = setup.service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'immediate')
    )
    await expect(waiting).resolves.toMatchObject({ accepted: true })
    await expect(submitted).resolves.toMatchObject({ success: true })
  })

  it('approval-waiter-is-registered-before-publish-and-isolated-by-partner', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const otherPartner = {
      ...(await seedPartner(setup.storage)),
      id: 'partner-2',
      name: '另一个伙伴'
    }
    await setup.storage.partner.savePartner(otherPartner)
    const other = await setup.service.submit({
      partnerId: otherPartner.id,
      contentNodes: [{ kind: 'text', text: '另一个任务' }],
      executionPermission: 'review',
      mainModel: { configId: 'mock-config', modelName: 'mock-model' }
    })
    const service = setup.service
    const first = service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'own'))
    const second = service['requestApprovalBatch'](
      other.run!.id,
      approvalRequest(other.run!.id, 'other')
    )
    await waitForCondition(
      () => setup.events.filter((event) => event.type === 'approval_batch_required').length === 2
    )
    expect(
      (
        await setup.service.decideApprovalBatch({
          runId: other.run!.id,
          batchId: 'own',
          decisions: [{ itemId: 'item-own', action: 'approve' }]
        })
      ).success
    ).toBe(false)
    const decision = setup.service.decideApprovalBatch({
      runId: run.id,
      batchId: 'own',
      decisions: [{ itemId: 'item-own', action: 'reject' }]
    })
    expect((await decision).success).toBe(true)
    await expect(first).resolves.toMatchObject({
      accepted: true,
      decisions: [{ action: 'reject' }]
    })
    expect((await setup.storage.aiRun.getRun(other.run!.id))?.pendingApproval?.batchId).toBe(
      'other'
    )
    await setup.service.cancelRun(other.run!.id)
    await expect(second).resolves.toMatchObject({ accepted: false })
  })

  it('run-events-update-assistant-message-and-run', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service

    await service['queueRunEvent'](run.id, {
      type: 'answer_token',
      runId: run.id,
      token: 'Hello'
    })
    await service['queueRunEvent'](run.id, {
      type: 'answer_completed',
      runId: run.id,
      text: 'Hello world'
    })
    await service['queueRunEvent'](run.id, {
      type: 'run_completed',
      runId: run.id
    })

    const messages = await listPartnerMessages(setup.service, 'partner-1')
    const storedRun = await setup.storage.aiRun.getRun(run.id)

    expect(messages[1].content).toBe('Hello world')
    expect(storedRun?.status).toBe('completed')
    expect(storedRun?.finalAnswer).toBe('Hello world')
    expect(setup.events.map((event) => event.type)).toContain('answer_completed')
    expect(setup.events.map((event) => event.type)).toContain('run_completed')
  })

  it('notifies the terminal callback after the run is persisted', async () => {
    const terminalRuns: Array<{ run: AiRunRecord; status: string }> = []
    const setup = await createTestService({
      onRunTerminal: (run, status) => terminalRuns.push({ run, status })
    })
    const run = await submitAiRun(setup)
    const service = setup.service

    await service['queueRunEvent'](run.id, {
      type: 'run_failed',
      runId: run.id,
      source: 'internal',
      message: '失败'
    })

    expect(terminalRuns).toHaveLength(1)
    expect(terminalRuns[0].status).toBe('failed')
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('failed')
  })

  it.each([
    {
      name: 'failed',
      terminalEvent: (runId: string): AiRunEvent => ({
        type: 'run_failed',
        runId,
        source: 'internal',
        message: '模型连接中断'
      }),
      expectedContent: '草稿内容\n\n失败：模型连接中断'
    },
    {
      name: 'cancelled',
      terminalEvent: (runId: string): AiRunEvent => ({
        type: 'run_cancelled',
        runId
      }),
      expectedContent: '草稿内容'
    }
  ])(
    'keeps applied artifacts when a run is $name',
    async ({ name, terminalEvent, expectedContent }) => {
      const setup = await createTestService()
      const run = await submitAiRun(setup)
      const service = setup.service
      const filePath = path.join(setup.workspaceRoot, 'result.md')

      await service['queueRunEvent'](run.id, {
        type: 'answer_token',
        runId: run.id,
        token: '草稿内容'
      })
      await service['queueRunEvent'](run.id, {
        type: 'file_artifact',
        runId: run.id,
        taskId: run.id,
        artifactId: 'artifact-1',
        capability: 'text_file',
        path: filePath,
        fileName: 'result.md',
        operation: 'updated',
        applyId: 'change-1',
        createdAt: Date.now()
      })
      await service['queueRunEvent'](run.id, terminalEvent(run.id))

      const messages = await listPartnerMessages(setup.service, 'partner-1')
      const assistantMessage = messages.find((message) => message.role === 'assistant')
      const storedRun = await setup.storage.aiRun.getRun(run.id)

      expect(assistantMessage?.content).toBe(expectedContent)
      expect(assistantMessage?.artifacts).toEqual([
        {
          kind: 'file',
          capability: 'text_file',
          path: filePath,
          fileName: 'result.md',
          operation: 'updated',
          applyId: 'change-1'
        }
      ])
      expect(storedRun?.artifacts).toEqual(assistantMessage?.artifacts)
      if (name === 'cancelled') {
        expect(storedRun?.status).toBe('cancelled')
        expect(storedRun?.error).toBeUndefined()
        expect(storedRun?.finalAnswer).toBeUndefined()
      }
    }
  )

  it('autostart-run-emits-process-events-after-run-started', async () => {
    const setup = await createTestService({ autoStartRuns: true })
    const run = await submitAiRun(setup)

    await waitForCondition(() =>
      setup.events.some((event) => event.type === 'assistant_process_group_started')
    )
    await waitForCondition(() => setup.events.some((event) => event.type === 'run_failed'))

    const storedRun = await setup.storage.aiRun.getRun(run.id)

    expect(setup.events.map((event) => event.type)).toContain('run_started')
    expect(setup.events.map((event) => event.type)).toContain('assistant_process_group_started')
    expect(storedRun?.status).toBe('failed')
  })

  it('does-not-attribute-uncontrolled-workspace-changes-when-a-run-finishes', async () => {
    const setup = await createTestService({ autoStartRuns: true })
    const runner = vi.spyOn(AiRunService, 'getInstance').mockReturnValue({
      run: async (payload) => {
        await writeFile(
          path.join(setup.workspaceRoot, 'uncontrolled-change.txt'),
          'external change'
        )
        return createCompletedAiRunState({
          runId: payload.runId,
          partnerId: payload.partnerId,
          input: payload.input,
          finalDeliveryMarkdown: '完成，但没有调用文件工具或终端。'
        })
      }
    } as unknown as AiRunService)
    try {
      const run = await submitAiRun(setup)
      await waitForCondition(() => setup.events.some((event) => event.type === 'run_completed'))

      const records = await setup.storage.aiFileChange.listRecords({
        partnerId: run.partnerId,
        runId: run.id
      })
      expect(
        await access(path.join(setup.workspaceRoot, 'uncontrolled-change.txt')).then(() => true)
      ).toBe(true)
      expect(records.items).toEqual([])
      expect(setup.events.filter((event) => event.type === 'file_artifact')).toEqual([])
    } finally {
      runner.mockRestore()
    }
  })

  it('approval-required-is-restored-through-session-snapshot', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service

    await service['queueRunEvent'](run.id, {
      type: 'approval_batch_required',
      runId: run.id,
      taskId: 'task-1',
      batchId: 'batch-1',
      items: [
        {
          itemId: 'item-1',
          order: 1,
          toolName: 'terminal_run',
          command: 'echo hello',
          commandExplanation: '输出问候语',
          reason: '测试审批'
        }
      ],
      createdAt: Date.now()
    })

    const snapshot = await setup.service.getPartnerSnapshot('partner-1')

    expect(snapshot.activeRuns[0].run.status).toBe('waiting_approval')
    expect(snapshot.activeRuns[0].pendingApproval?.batchId).toBe('batch-1')
  })

  it('session-open-returns-messages-and-active-runs-with-message-log', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: run.id,
      entries: [
        { kind: 'annotation', eventType: 'thinking_started', payload: {} },
        { kind: 'assistant', content: '先检索资料', toolCalls: [] },
        { kind: 'annotation', eventType: 'thinking_completed', payload: {} }
      ]
    })
    const listRunsByMessageIdsSpy = vi.spyOn(setup.storage.aiRun, 'listRunsByMessageIds')

    const opened = await setup.service.openPartner({ partnerId: 'partner-1', limit: 50 })

    expect(opened.messages).toHaveLength(2)
    expect(opened.activeRuns).toHaveLength(1)
    expect(opened.activeRuns[0].messageLogRecords?.map((record) => record.entry.kind)).toEqual([
      'user',
      'annotation',
      'assistant',
      'annotation'
    ])
    expect(listRunsByMessageIdsSpy).not.toHaveBeenCalled()
    listRunsByMessageIdsSpy.mockRestore()
  })

  it('completed-run-message-log-is-restored-through-session-snapshot', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: run.id,
      entries: [
        { kind: 'annotation', eventType: 'thinking_started', payload: {} },
        { kind: 'assistant', content: '先检索资料', toolCalls: [] },
        { kind: 'annotation', eventType: 'thinking_completed', payload: {} }
      ]
    })

    await service['queueRunEvent'](run.id, {
      type: 'answer_completed',
      runId: run.id,
      text: 'final'
    })
    await service['queueRunEvent'](run.id, {
      type: 'run_completed',
      runId: run.id
    })

    const snapshot = await setup.service.getPartnerSnapshot('partner-1')

    expect(snapshot.activeRuns).toEqual([])
    expect(snapshot.runs).toHaveLength(1)
    expect(snapshot.runs?.[0].run.status).toBe('completed')
    expect(snapshot.runs?.[0].messageLogRecords).toHaveLength(4)
    expect(snapshot.runs?.[0].messageLogRecords?.[2].entry).toMatchObject({
      kind: 'assistant',
      content: '先检索资料'
    })
  })

  it('completed-run-message-log-is-restored-through-run-summaries', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: run.id,
      entries: [
        { kind: 'annotation', eventType: 'thinking_started', payload: {} },
        { kind: 'assistant', content: '先检索资料', toolCalls: [] },
        { kind: 'annotation', eventType: 'thinking_completed', payload: {} }
      ]
    })

    await service['queueRunEvent'](run.id, {
      type: 'answer_completed',
      runId: run.id,
      text: 'final'
    })
    await service['queueRunEvent'](run.id, {
      type: 'run_completed',
      runId: run.id
    })

    const summaries = await setup.service.getPartnerRunSummaries('partner-1')

    expect(summaries.runs).toHaveLength(1)
    expect(summaries.runs[0].run.status).toBe('completed')
    expect(summaries.runs[0].messageLogRecords).toHaveLength(4)
    expect(summaries.runs[0].messageLogRecords?.[1].entry).toMatchObject({
      kind: 'annotation',
      eventType: 'thinking_started'
    })
  })

  it('stops an active AI request without treating exit as a manual cancellation', async () => {
    const request = Promise.withResolvers<void>()
    let started = false
    const setup = await createTestService({
      autoStartRuns: true,
      llmDriver: {
        chatTools: async () => {
          started = true
          await request.promise
          return { message: new AIMessage('迟到的输出'), finishReason: 'stop' }
        }
      }
    })
    await setup.storage.llm.save({
      id: 'mock-config', name: 'mock-model', providerKind: 'openai-compatible',
      base_url: 'https://example.invalid', api_key: 'synthetic'
    })
    const run = await submitAiRun(setup)
    try {
      await waitForCondition(() => started)
      setup.service.beginShutdown()
    } finally {
      request.resolve()
    }
    await waitForCondition(() => !setup.service.hasActivePartnerRun(run.partnerId))
    await setup.service.flushInterruptedRuns()
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('running')
    expect(setup.events.map(event => event.type)).not.toContain('run_cancelled')
    await setup.service.failInterruptedRuns()
    expect((await setup.storage.aiRun.getRun(run.id))?.failureCode).toBe('process_interrupted')
  })

  it('preserves partial output on shutdown and recovers the run as interrupted', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const internal = setup.service
    const pending = internal['queueRunEvent'](run.id, {
      type: 'answer_token', runId: run.id, token: '已有输出'
    })
    setup.service.beginShutdown()
    await Promise.all([pending, setup.service.flushInterruptedRuns()])
    await internal['queueRunEvent'](run.id, { type: 'run_cancelled', runId: run.id })
    expect(await setup.storage.aiRun.getRun(run.id)).toMatchObject({
      status: 'running', partialAnswer: '已有输出'
    })
    expect(await setup.service.submit({
      partnerId: run.partnerId,
      contentNodes: [{ kind: 'text', text: '新消息' }],
      mainModel: run.mainModel
    })).toMatchObject({ success: false, error: '应用正在退出' })
    await setup.service.failInterruptedRuns()
    expect(await setup.storage.aiRun.getRun(run.id)).toMatchObject({
      failureCode: 'process_interrupted', partialAnswer: '已有输出'
    })
  })

  it('startup-recovery-marks-interrupted-runs-failed', async () => {
    const setup = await createTestService()
    await seedPartner(setup.storage)
    const now = Date.now()
    await setup.storage.aiRun.saveRun({
      id: 'run-1',
      partnerId: 'partner-1',
      userMessageId: 'user-1',
      assistantMessageId: 'assistant-1',
      status: 'running',
      input: '测试中断',
      partialAnswer: '',
      modelName: 'mock-model',
      mainModel: { configId: 'mock-config', modelName: 'mock-model' },
      preference: 'local_sources_strict',
      executionPermission: 'review',
      createdAt: now,
      updatedAt: now
    })
    await setup.service.failInterruptedRuns()

    const storedRun = await setup.storage.aiRun.getRun('run-1')
    const messages = await listPartnerMessages(setup.service, 'partner-1')
    const assistantMessage = messages.find((message) => message.role === 'assistant')

    expect(storedRun?.status).toBe('failed')
    expect(storedRun?.failureCode).toBe('process_interrupted')
    expect(storedRun?.error).toContain('运行已中断')
    expect(assistantMessage?.content).toContain('运行已中断')
    expect(assistantMessage?.error).toBe(true)
  })

  it('retract-latest-turn-guards-running-and-non-latest-user-message', async () => {
    const runningSetup = await createTestService()
    const runningRun = await submitAiRun(runningSetup)
    const runningMessages = await listPartnerMessages(runningSetup.service, 'partner-1')
    const runningResponse = await runningSetup.service.retractLatestTurn({
      partnerId: 'partner-1',
      userMessageId: runningRun.userMessageId
    })
    expect(runningResponse.success).toBe(false)
    expect(runningResponse.error).toContain('仍在运行')
    expect(await listPartnerMessages(runningSetup.service, 'partner-1')).toHaveLength(
      runningMessages.length
    )

    const setup = await createTestService()
    await seedPartner(setup.storage)
    const baseTime = Date.now()
    await seedAiTurn(setup.storage, {
      runId: 'run-1',
      userMessageId: 'old-user',
      assistantMessageId: 'old-assistant',
      userContent: 'old',
      assistantContent: 'old reply',
      createdAt: baseTime
    })
    await seedAiTurn(setup.storage, {
      runId: 'run-2',
      userMessageId: 'latest-user',
      assistantMessageId: 'latest-assistant',
      userContent: 'latest',
      assistantContent: 'latest reply',
      createdAt: baseTime + 2
    })

    const response = await setup.service.retractLatestTurn({
      partnerId: 'partner-1',
      userMessageId: 'old-user'
    })

    expect(response.success).toBe(false)
    expect(response.error).toContain('最新')
    expect(await listPartnerMessages(setup.service, 'partner-1')).toHaveLength(4)
  })

  it('retract-latest-turn-removes-user-assistant-run-and-its-message-log', async () => {
    const setup = await createTestService()
    await seedPartner(setup.storage)
    const baseTime = Date.now()
    await seedAiTurn(setup.storage, {
      runId: 'kept-run',
      userMessageId: 'kept-user',
      assistantMessageId: 'kept-assistant',
      userContent: 'keep',
      assistantContent: 'kept reply',
      createdAt: baseTime
    })
    await seedAiTurn(setup.storage, {
      runId: 'retract-run',
      userMessageId: 'retract-user',
      assistantMessageId: 'retract-assistant',
      userContent: 'retract me',
      assistantContent: 'done',
      createdAt: baseTime + 2
    })
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: 'retract-run',
      entries: [{ kind: 'annotation', eventType: 'thinking_started', payload: {} }]
    })

    const response = await setup.service.retractLatestTurn({
      partnerId: 'partner-1',
      userMessageId: 'retract-user'
    })

    expect(response.success).toBe(true)
    expect(response.userMessage?.id).toBe('retract-user')
    expect(response.assistantMessageId).toBe('retract-assistant')
    expect(response.runId).toBe('retract-run')
    expect(response.messages.map((message) => message.id)).toEqual(['kept-user', 'kept-assistant'])
    expect(await setup.storage.aiRun.getRun('retract-run')).toBeNull()
    expect(await setup.storage.chatMessageLog.listByRun('retract-run')).toEqual([])
  })

  it('retract-latest-turn-keeps-message-log-for-a-different-run', async () => {
    const setup = await createTestService()
    await seedPartner(setup.storage)
    const baseTime = Date.now()
    await seedAiTurn(setup.storage, {
      runId: 'retract-run',
      userMessageId: 'retract-user',
      assistantMessageId: 'retract-assistant',
      userContent: 'replace this message',
      assistantContent: 'done',
      createdAt: baseTime
    })
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: 'newer-unfinished-run',
      entries: [{ kind: 'annotation', eventType: 'thinking_started', payload: {} }]
    })

    const response = await setup.service.retractLatestTurn({
      partnerId: 'partner-1',
      userMessageId: 'retract-user'
    })

    expect(response.success).toBe(true)
    expect(await setup.storage.chatMessageLog.listByRun('newer-unfinished-run')).toHaveLength(1)
  })

  it('delete-session-cleans-run-and-message-log-records', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: run.id,
      entries: [{ kind: 'annotation', eventType: 'thinking_started', payload: {} }]
    })

    await setup.service.deletePartner('partner-1')

    const partners = await setup.storage.partner.listPartners()
    const messages = await listPartnerMessages(setup.service, 'partner-1')
    const storedRun = await setup.storage.aiRun.getRun(run.id)
    const messageLog = await setup.storage.chatMessageLog.list('partner-1')

    expect(partners).toEqual([])
    expect(messages).toEqual([])
    expect(storedRun).toBeNull()
    expect(messageLog).toEqual([])
  })

  it('clear-partner-context-deletes-messages-and-runs-keeps-file-changes', async () => {
    const setup = await createTestService({ withCache: true })
    await seedPartner(setup.storage)
    await seedAiTurn(setup.storage, {
      runId: 'run-clear-1',
      userMessageId: 'user-clear-1',
      assistantMessageId: 'assistant-clear-1',
      userContent: 'hello',
      assistantContent: 'world',
      createdAt: Date.now()
    })
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: 'run-clear-1',
      entries: [
        {
          kind: 'user',
          content: 'hello',
          input: 'hello',
          context: { selectedReferences: [], attachments: [] }
        },
        {
          kind: 'assistant',
          content: 'world',
          toolCalls: []
        }
      ]
    })
    await setup.storage.aiFileChange.saveRecord({
      id: 'file-change-1',
      partnerId: 'partner-1',
      runId: 'run-clear-1',
      status: 'applied',
      capability: 'text_file',
      path: '/tmp/demo.txt',
      fileName: 'demo.txt',
      operation: 'updated',
      source: 'text_tool',
      changeCount: 1,
      insertCount: 1,
      deleteCount: 0,
      createdAt: Date.now(),
      updatedAt: Date.now()
    })

    const response = await setup.service.clearPartnerContext('partner-1')
    expect(response.success).toBe(true)

    const partners = await setup.storage.partner.listPartners()
    const messageLog = await setup.storage.chatMessageLog.list('partner-1')
    const storedRun = await setup.storage.aiRun.getRun('run-clear-1')
    const fileChanges = await setup.storage.aiFileChange.listRecords({ partnerId: 'partner-1' })

    expect(partners).toHaveLength(1)
    expect(messageLog).toEqual([])
    expect(storedRun).toBeNull()
    expect(fileChanges.items).toHaveLength(1)
    expect(fileChanges.items[0]?.id).toBe('file-change-1')
  })

  it('clear-partner-context-deletes-caches-and-selected-file-history', async () => {
    const setup = await createTestService({ withCache: true })
    await seedPartner(setup.storage)
    const source = path.join(setup.workspaceRoot, 'formal.md')
    await writeFile(source, 'A')
    const files = new AiFileChangeService(setup.storage.aiFileChange)
    const saved = await files.sessions.write('partner-1', 'clear-cache-run', {
      sourcePath: source,
      buffer: Buffer.from('B'),
      capability: 'text_file'
    })
    await files.sessions.finalize('partner-1', 'clear-cache-run')
    await seedAiTurn(setup.storage, {
      runId: 'clear-cache-run',
      userMessageId: 'clear-user',
      assistantMessageId: 'clear-assistant',
      userContent: 'edit file',
      assistantContent: 'done',
      createdAt: Date.now()
    })
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: 'clear-cache-run',
      entries: [
        {
          kind: 'user',
          content: 'edit file',
          input: 'edit file',
          context: { selectedReferences: [], attachments: [] }
        }
      ]
    })
    expect((await setup.service.clearPartnerContext('partner-1', true)).success).toBe(true)
    expect(await setup.storage.chatMessageLog.list('partner-1')).toEqual([])
    expect(await setup.storage.aiRun.getRun('clear-cache-run')).toBeNull()
    expect(
      (await setup.storage.aiFileChange.listRecords({ partnerId: 'partner-1' })).items
    ).toEqual([])
    await expect(access(saved.record.beforeSnapshotPath!)).rejects.toThrow()
    expect(await readFile(source, 'utf8')).toBe('B')
  })

  it('retract-latest-turn-deletes-run-and-message-log', async () => {
    const setup = await createTestService()
    await seedPartner(setup.storage)
    const baseTime = Date.now()
    await seedAiTurn(setup.storage, {
      runId: 'retract-run',
      userMessageId: 'retract-user',
      assistantMessageId: 'retract-assistant',
      userContent: 'retract me',
      assistantContent: 'done',
      createdAt: baseTime
    })
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: 'retract-run',
      entries: [
        {
          kind: 'user',
          content: 'retract me',
          input: 'retract me',
          context: { selectedReferences: [], attachments: [] }
        },
        { kind: 'assistant', content: 'done', toolCalls: [] }
      ]
    })

    const response = await setup.service.retractLatestTurn({
      partnerId: 'partner-1',
      userMessageId: 'retract-user'
    })

    expect(response.success).toBe(true)
    expect(await setup.storage.chatMessageLog.listByRun('retract-run')).toEqual([])
    expect(await setup.storage.aiRun.getRun('retract-run')).toBeNull()
  })

  it('retract-latest-turn-removes-compaction-checkpoint-and-restores-previous-floor', async () => {
    const setup = await createTestService()
    await seedPartner(setup.storage)
    const baseTime = Date.now()
    await seedAiTurn(setup.storage, {
      runId: 'kept-run',
      userMessageId: 'kept-user',
      assistantMessageId: 'kept-assistant',
      userContent: 'keep',
      assistantContent: 'kept reply',
      createdAt: baseTime
    })
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: 'kept-run',
      entries: [
        {
          kind: 'user',
          content: 'keep',
          input: 'keep',
          context: { selectedReferences: [], attachments: [] }
        },
        { kind: 'assistant', content: 'kept reply', toolCalls: [] },
        {
          kind: 'annotation',
          eventType: 'compaction_checkpoint',
          payload: {
            compactBlockId: 'kept-compact',
            throughSeq: 2,
            sourceMessageCount: 2,
            summary: '保留这轮'
          }
        }
      ]
    })
    await seedAiTurn(setup.storage, {
      runId: 'retract-run',
      userMessageId: 'retract-user',
      assistantMessageId: 'retract-assistant',
      userContent: 'new topic',
      assistantContent: 'new reply',
      createdAt: baseTime + 2
    })
    await setup.storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1',
      runId: 'retract-run',
      entries: [
        {
          kind: 'user',
          content: 'new topic',
          input: 'new topic',
          context: { selectedReferences: [], attachments: [] }
        },
        { kind: 'assistant', content: 'new reply', toolCalls: [] },
        {
          kind: 'annotation',
          eventType: 'compaction_checkpoint',
          payload: {
            compactBlockId: 'retract-compact',
            throughSeq: 5,
            sourceMessageCount: 2,
            summary: '新摘要'
          }
        }
      ]
    })

    const before = resolveHistoryFloor(await setup.storage.chatMessageLog.list('partner-1'))
    expect(before.historyFloorSeq).toBe(5)
    const response = await setup.service.retractLatestTurn({
      partnerId: 'partner-1',
      userMessageId: 'retract-user'
    })
    const remaining = await setup.storage.chatMessageLog.list('partner-1')
    const after = resolveHistoryFloor(remaining)

    expect(response.success).toBe(true)
    expect(remaining.every((record) => record.runId === 'kept-run')).toBe(true)
    expect(after.historyFloorSeq).toBe(2)
    expect(after.compactionCheckpoint?.compactBlockId).toBe('kept-compact')
  })
})


describe('product telemetry from the real run service', () => {
  it('counts accepted messages and one completed run, not model or child progress', async () => {
    const setup = await createTestService()
    const capture = vi.spyOn(setup.telemetry, 'captureRunModel')
      .mockReturnValueOnce({ modelSource: 'free', modelRef: '7' })
      .mockReturnValue({ modelSource: 'managed', modelRef: '8' })
    const run = await submitAiRun(setup)
    expect(setup.telemetry.track).toHaveBeenCalledWith('message_submitted')
    const service = setup.service
    await service['queueRunEvent'](run.id, {
      type: 'llm_request_state',
      runId: run.id,
      callId: 'request-1',
      requesting: false,
      createdAt: Date.now()
    })
    expect(setup.telemetry.track).toHaveBeenCalledTimes(1)
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    expect(setup.telemetry.track).toHaveBeenCalledTimes(2)
    expect(capture).toHaveBeenCalledTimes(1)
    expect(setup.telemetry.track).toHaveBeenLastCalledWith('run_finished', {
      outcome: 'completed', model: { modelSource: 'free', modelRef: '7' }
    }, expect.stringMatching(/^[0-9a-f-]{36}$/))
  })
  it.each(['run_failed', 'run_cancelled'] as const)('classifies %s without emitting a successful result', async type => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    const event: AiRunEvent = type === 'run_failed'
      ? { type, runId: run.id, source: 'provider', code: 'llm_request_failed', message: 'private diagnostic sentinel' }
      : { type, runId: run.id }
    await service['queueRunEvent'](run.id, event)
    const metadata = type === 'run_failed' ? { outcome: 'failed', failureCode: 'llm_request_failed' } : { outcome: 'cancelled' }
    expect(setup.telemetry.track).toHaveBeenLastCalledWith('run_finished', metadata, expect.any(String))
    expect(JSON.stringify(vi.mocked(setup.telemetry.track).mock.calls)).not.toContain('private diagnostic sentinel')
  })
})
