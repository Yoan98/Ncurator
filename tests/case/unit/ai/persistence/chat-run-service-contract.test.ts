import * as desktopAccount from '../../../../../src/main/services/officialApi/desktopAccount'
import { RemoteWorkbench } from '../../../../../src/main/services/remote/RemoteWorkbench'
import { RemoteFiles } from '../../../../../src/main/services/remote/RemoteFiles'
import { AttachmentService } from '../../../../../src/main/services/attachments/AttachmentService'
import { SideChats, sideChatContext } from '../../../../../src/main/services/ai/SideChats'
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { getAppRuntime, initializeAppRuntime } from '../../../../../src/main/services/app/AppRuntime'
import { AIMessage } from '@langchain/core/messages'
import { getAiContextUsage } from '../../../../../src/main/services/ai/contextUsage'
import type { AiApprovalBatchRequest } from '../../../../../src/main/services/ai/types'
import { FREE_MODEL_CATALOG_TTL_MS, toFreeModelConfigId } from '../../../../../src/shared/freeModels'
import { FreeModelCatalogService } from '../../../../../src/main/services/llm/FreeModelCatalogService'
import { seedFreeModelToken } from '../../../../../src/main/services/officialApi/freeModelToken'
import { TelemetryService } from '../../../../../src/main/services/telemetry/TelemetryService'
import { ChatRunService } from '../../../../../src/main/services/ai/ChatRunService'
import { resolveHistoryFloor } from '../../../../../src/main/services/ai/human/memory/transcript'
import { AiRunService } from '../../../../../src/main/services/ai/AiRunService'
import { createAiRunContext } from '../../../../../src/main/services/ai/runtime'
import { executeBrowserCommand } from '../../../../../src/main/services/browser/engine/host'
import { AiRunResourceManager } from '../../../../../src/main/services/ai/run/AiRunResourceManager'
import { createCompletedAiRunState, createContinuedAiRunState } from '../../../../../src/main/services/ai/run/state'
import { AiFileChangeService } from '../../../../../src/main/services/ai/fileChanges/AiFileChangeService'
import { StorageService } from '../../../../../src/main/services/storage/StorageService'
import { PartnerCacheService } from '../../../../../src/main/services/assets/PartnerCacheService'
import { EmbeddingService } from '../../../../../src/main/services/vector/EmbeddingService'
import type {
  AiApprovalBatchDecision,
  AiRunEvent,
  AiRunRecord,
  ChatMessage,
  Partner,
  PendingChatMessage
} from '../../../../../src/shared/types'

vi.mock('../../../../../src/main/services/app/ServiceEnvironment', () =>
  import('../../../../harness/core/desktopGatewayEnvironment'))

type TestService = {
  deps: ConstructorParameters<typeof ChatRunService>[0]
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
  description: '创建核对结果',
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
const activeServices: TestService[] = []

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
  packagedTelemetry?: boolean
  autoStartRuns?: boolean
  onExecutionActivityChange?: (running: boolean) => void
  resolveHumanRuntimeOverrides?: ConstructorParameters<typeof ChatRunService>[0]['resolveHumanRuntimeOverrides']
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
  const aiFileChangeService = new AiFileChangeService(storage.aiFileChange)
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
  if (options?.withCache || options?.packagedTelemetry) {
    vi.stubEnv('NCURATOR_USER_DATA_PATH', path.join(root, 'user-data'))
  }
  const partnerCacheService = options?.withCache
    ? new PartnerCacheService({
        partners: storage.partner,
        ui: storage.workbenchUi,
        fileChanges: storage.aiFileChange,
        isPartnerBusy: (id) => service.hasActivePartnerRun(id)
      })
    : undefined
  const telemetry = new TelemetryService({
    userDataPath: root, appVersion: '1.0.12', isPackaged: options?.packagedTelemetry ?? false
  })
  vi.spyOn(telemetry, 'track')
  const deps: TestService['deps'] = {
    telemetryService: telemetry,
    isImageGenerationEnabled: async () => (await storage.appSettings.get()).imageGenerationEnabled,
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
    aiFileChangeService,
    runResourceManager: new AiRunResourceManager(),
    broadcastEvent: (event) => {
      events.push(event)
      options?.observeEvent?.(event)
    },
    autoStartRuns: options?.autoStartRuns ?? false,
    onExecutionActivityChange: options?.onExecutionActivityChange,
    resolveHumanRuntimeOverrides: options?.resolveHumanRuntimeOverrides,
    llmDriver: options?.llmDriver,
    bindManagedModel: options?.bindManagedModel,
    onRunTerminal: options?.onRunTerminal
  }
  const service = new ChatRunService(deps)
  const setup = { deps, workspaceRoot, storage, service, events, telemetry }
  activeServices.push(setup)
  return setup
}

const seedPartner = async (storage: StorageService, id = 'partner-1'): Promise<Partner> => {
  const partner: Partner = {
    id,
    name: `测试伙伴 ${id}`,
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
  await Promise.all(activeServices.splice(0).map(async ({ service, storage }) => {
    service.beginShutdown()
    await service.flushInterruptedRuns()
    await storage.close()
  }))
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('unit ai persistence backend', () => {
  it('preserves main chat quotes through submission, queuing and reloading', async () => {
    const { storage, service } = await createTestService()
    await seedPartner(storage)
    const quotes = [{ messageId: 'source', offset: 8, text: 'line 1\n  line 2' }]
    const request = {
      preference: 'default' as const,
      partnerId: 'partner-1',
      quotes,
      contentNodes: [{ kind: 'text' as const, text: 'explain' }],
      mainModel: { configId: 'mock-config', modelName: 'mock-model' }
    }
    expect((await service.submit({ ...request, contentNodes: [] })).success).toBe(false)
    const first = await service.submit(request)
    expect(first.userMessage?.quotes).toEqual(quotes)
    const logged = await storage.chatMessageLog.listForModel(request.partnerId)
    expect(logged[0].entry).toMatchObject({
      kind: 'user',
      content: expect.stringContaining('<用户选中的文本>\n1. line 1\n  line 2\n</用户选中的文本>')
    })
    const second = await service.submit({ ...request, contentNodes: [] })
    expect(second.queued).toBe(true)
    expect(second.userMessage?.quotes).toEqual(quotes)
    const { messages } = await service.getPartnerSnapshot(request.partnerId)
    expect(messages.filter((m) => m.role === 'user').map((m) => m.quotes)).toEqual([quotes, quotes])
  })

  it('omits restricted calls and matching receipts while preserving parallel allowed calls', async () => {
    const { storage } = await createTestService()
    await seedPartner(storage)
    const runId = 'parent'
    const records = await storage.chatMessageLog.appendBatch({
      partnerId: 'partner-1', runId,
      entries: [
        { kind: 'assistant', content: '', toolCalls: [
          { id: 'load', name: 'load_toolset', args: { toolsetNames: ['chat-history'] } }
        ] },
        { kind: 'tool', toolName: 'load_toolset', toolCallId: 'load', ok: true, content: 'chat-history' },
        { kind: 'assistant', content: 'working', toolCalls: [
          { id: 'read', name: 'read_chat_history', args: {} },
          { id: 'search', name: 'web_search', args: { query: 'item' } }
        ] },
        { kind: 'tool', toolName: 'read_chat_history', toolCallId: 'read', ok: true, content: 'private' },
        { kind: 'tool', toolName: 'web_search', toolCallId: 'search', ok: true, content: 'ok' },
        { kind: 'assistant', content: 'result', toolCalls: [] }
      ]
    })
    const inherited = [...sideChatContext(records, new Set([runId]))].map((r) => r.entry)
    expect(inherited).toEqual([
      { kind: 'assistant', content: 'working', toolCalls: [
        { id: 'search', name: 'web_search', args: { query: 'item' } }
      ] },
      records[4].entry, records[5].entry
    ])
    expect(records[0].entry).toMatchObject({ toolCalls: [{ id: 'load' }] })
  })

  it('keeps parallel side chats, ordered quotes and their deletion isolated from the main partner', async () => {
    const setup = await createTestService()
    vi.stubEnv('NCURATOR_USER_DATA_PATH', path.join(setup.workspaceRoot, 'userData'))
    await submitAiRun(setup)
    const chats = new SideChats(
      setup.deps,
      () => {},
      () => {}
    )
    try {
      const first = await chats.open('partner-1')
      const second = await chats.open('partner-1')
      const quotes = [
        { messageId: 'a', source: 'process:step', offset: 15, text: '第一段\nx < y && y > z' },
        { messageId: 'b', text: '第二段' }
      ]
      const response = await chats.submit({
        partnerId: first,
        preference: 'default',
        executionPermission: 'review',
        contentNodes: [{ kind: 'text', text: '追问' }],
        quotes,
        mainModel: { configId: 'mock-config', modelName: 'mock-model' }
      })
      expect(response.success).toBe(true)
      const snapshot = await chats.runs.getPartnerSnapshot(first)
      expect(snapshot.messages[0]).toMatchObject({ quotes, content: '追问' })
      const entry = snapshot.activeRuns[0].messageLogRecords?.find(
        (r) => r.entry.kind === 'user'
      )?.entry
      expect(entry?.kind === 'user' && entry.content).toContain(
        '<用户诉求>\n追问\n</用户诉求>\n\n<用户选中的文本>\n1. 第一段\nx < y && y > z\n\n2. 第二段\n</用户选中的文本>'
      )
      if (entry?.kind === 'user') {
        expect(entry.content).not.toContain('process:step')
        expect(entry.content.match(/<用户选中的文本>/g)).toHaveLength(1)
      }
      expect((await chats.runs.getPartnerSnapshot(second)).messages).toEqual([])
      await chats.close(first)
      expect(chats.owner(first)).toBeUndefined()
      expect(chats.owner(second)).toBe('partner-1')
      expect((await chats.runs.getPartnerSnapshot(first)).messages).toEqual([])
      expect(
        (await setup.service.listPartnerMessages('partner-1')).map((item) => item.content)
      ).not.toContain('追问')
    } finally {
      await chats.shutdown()
    }
  })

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
      type: 'background_task_stream',
      runId: 'owner-stream',
      partnerId: 'partner-1',
      taskId: 'child-stream',
      stream: { text: '子任务公开文字', role: 'answer' }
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
    expect(events.map((event) => event.type)).toEqual(['background_task_stream', 'llm_request_state'])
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

  it('transfers open engine resources through an actual queued turn and releases them only once', async () => {
    const gates = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const pageReady = Promise.withResolvers<void>()
    const actions: string[] = []
    let calls = 0
    const setup = await createTestService({
      autoStartRuns: true,
      llmDriver: {
        chatTools: async () => {
          await gates[calls++]?.promise
          return { message: new AIMessage('收到'), finishReason: 'stop' }
        }
      }
    })
    await setup.storage.llm.save({
      id: 'mock-config', name: 'mock-model', providerKind: 'openai-compatible',
      base_url: 'https://example.invalid', api_key: 'synthetic'
    })
    const runs = vi.spyOn(AiRunService.getInstance(), 'run')
    const release = vi.spyOn(setup.deps.runResourceManager, 'releaseRun')
    try {
      const first = await submitAiRun(setup)
      await waitForCondition(() => calls === 1)
      const [payload, deps] = runs.mock.calls[0]
      const original = createAiRunContext(payload, {
        ...deps,
        browserUseService: {
          createTab: async () => ({ id: 'tab' }),
          ensureAutomationTab: async () => ({ id: 'tab' }),
          getActiveTabId: () => 'tab',
          listTabs: () => [],
          navigate: async () => {},
          run: async (input) => {
            actions.push(input.action)
            if (input.action === 'extract') {
              await pageReady.promise
              input.abortSignal?.throwIfAborted()
              return {
                action: 'extract', tabId: input.tabId, page: { url: 'https://example.org/' },
                result: { extracted: 'page text' }
              }
            }
            return { action: 'list_tabs', tabs: [], result: null }
          }
        }
      })
      const task = original.engineTask
      const inFlight = executeBrowserCommand(original, ['extract', 'tab', '正文'])
      await waitForCondition(() => actions.length === 1)
      const next = await setup.service.submit({
        partnerId: first.partnerId,
        mainModel: first.mainModel,
        contentNodes: [{ kind: 'text', text: '继续刚才的工作' }]
      })
      expect(next.queued).toBe(true)
      gates[0].resolve()
      await waitForCondition(() => calls === 2)
      expect(runs.mock.calls[1][0].runId).not.toBe(first.id)
      expect(runs.mock.calls[1][1].engineTask).toBe(task)
      expect(release).not.toHaveBeenCalled()
      pageReady.resolve()
      await expect(inFlight).resolves.toMatchObject({ content: 'page text' })
      // A CLI launched by the first run only reaches the engine after handoff.
      const finish = task.writes.start()
      await expect(executeBrowserCommand(original, ['tabs'])).resolves.toMatchObject({ action: 'list_tabs' })
      expect(actions).toEqual(['extract', 'list_tabs'])
      finish()
      gates[1].resolve()
      await waitForCondition(() => release.mock.calls.length > 0)
      expect(release.mock.calls).toEqual([[first.id]])
      expect(() => task.writes.start()).toThrow('RUN_CLOSED')
      await expect(executeBrowserCommand(original, ['tabs'])).rejects.toThrow('RUN_CLOSED')
      expect(actions).toEqual(['extract', 'list_tabs'])
    } finally {
      pageReady.resolve()
      for (const gate of gates) gate.resolve()
      runs.mockRestore()
      release.mockRestore()
    }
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
    expect(snapshot['activeRuns'].map((item) => item.run.input)).toEqual(['第三条追加消息'])
    expect(snapshot.activeRuns[0]?.run.userMessageId).toBe(thirdQueuedMessage?.id)
    const restored = await setup.service.openPartner({ partnerId: 'partner-1', limit: 1 })
    const visible = restored.messages.filter(item => item.role === 'user')
    expect(visible.map(item => item.content)).toEqual(messages.map(item => item.content))
    expect(new Set(restored.messages.map(item => item.conversationRunId))).toEqual(new Set([run.id]))
    expect(visible.slice(1).map(item => item.processAnchor?.runId)).toEqual([run.id, run.id, run.id])
    expect((await setup.storage.aiRun.getRun(run.id))?.pendingMessages).toEqual([])
    // Parking two context records and starting the continuation do not finish the main run.
    expect(vi.mocked(setup.telemetry.track).mock.calls.map(([event]) => event))
      .toEqual(Array(4).fill('message_submitted'))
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
    expect(setup.telemetry.track).not.toHaveBeenCalled()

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
    expect(setup.telemetry.track).toHaveBeenCalledTimes(1)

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
    expect(snapshot['activeRuns'].map(({ run }) => run)).toMatchObject([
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
      expect(snapshot['activeRuns'].map((item) => item.run.input)).toEqual(['校验期间到达的追加消息'])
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

  it('requires logout confirmation for a managed child after the parent has finished', async () => {
    const session = new AbortController()
    const setup = await createTestService({
      bindManagedModel: ({ configId, modelName }) => ({
        session: session.signal,
        modelConfig: { id: configId, name: modelName, model_name: modelName,
          providerKind: 'openai-compatible', base_url: 'https://example.invalid', api_key: 'synthetic' }
      })
    })
    const partner = await seedPartner(setup.storage)
    const { service } = setup
    const run = (await service.submit({
      partnerId: partner.id, mainModel: { configId: 'managed:1', modelName: 'model' },
      contentNodes: [{ kind: 'text', text: '委托核对' }]
    })).run!
    const tasks = service['backgroundTasks']
    service['retainBackgroundBinding'](run.id, service['activeRuns'].get(run.id)!.managed!)
    tasks.register({
      id: 'review', partnerId: partner.id, runId: run.id, ownerRunId: run.id,
      kind: 'subagent', name: '核对', status: 'running', createdAt: Date.now(), messages: []
    }, async () => { await tasks.finish('review', 'cancelled') })
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    expect(service.hasManagedSessionWork(session.signal)).toBe(true)
    tasks.update('review', { status: 'waiting_approval' })
    expect(service.hasManagedSessionWork(session.signal)).toBe(true)
    expect(service.hasManagedSessionWork(new AbortController().signal)).toBe(false)
    session.abort()
    await waitForCondition(() => !tasks.hasWorkFromRun(run.id))
    expect(service.hasManagedSessionWork(session.signal)).toBe(false)
  })

  it('syncs the remote selection and strength to the desktop and deduplicates a retried submission', async () => {
    const account = new desktopAccount.DesktopAccount(crypto.randomUUID(), {
      store: { read: () => null, readForLogout: () => null, save: vi.fn(), block: vi.fn(), clear: vi.fn() },
      post: vi.fn(), wallet: vi.fn(), profile: vi.fn(), managedCall: vi.fn(), openBrowser: vi.fn()
    })
    const rates = { input: '1', output: '1', cachedInput: null }
    const models = vi.spyOn(desktopAccount, 'readManagedModels').mockResolvedValue({
      status: 'ready', models: [{ id: '1', label: 'Fixture', description: null, capabilities: ['text'],
        iconUrl: 'https://example.invalid/icon.png', pricing: { allDay: { reference: rates, sale: rates }, discountRate: '1' },
        effort: { default: 'low', options: [{ value: 'low', label: '低' }, { value: 'high', label: '高' }] } }]
    })
    onTestFinished(() => { models.mockRestore() })
    const { storage, service } = await createTestService({
      bindManagedModel: ({ configId, modelName }) => ({
        session: account.getSessionSignal(),
        modelConfig: { id: configId, name: modelName, model_name: modelName,
          providerKind: 'openai-compatible', base_url: 'https://example.invalid', api_key: 'synthetic' }
      })
    })
    const partner = await seedPartner(storage)
    const changed = vi.fn()
    const create = vi.fn().mockResolvedValue({ success: true, partner: { id: 'new' } })
    const viewed = vi.fn()
    const remote = new RemoteWorkbench(storage, service, new RemoteFiles(new AttachmentService()), changed, create, async () => null, viewed)
    const call = (op: string, input = {}) => remote.handle(account, 'phone', { op, partner: partner.id, ...input }, () => true)
    const fresh = {name: ' 新伙伴 ', shape: 'hexagon', color: 'blue', memoryEnabled:false, skillNames:['private']}
    expect(await call('createPartner', {...fresh, shape:'invalid'})).toHaveProperty('error')
    expect(await call('createPartner', {...fresh,name:' '})).toHaveProperty('error')
    expect(create).not.toHaveBeenCalled()
    expect(await call('createPartner',fresh)).toEqual({id:'new'})
    expect(create).toHaveBeenCalledWith({name:'新伙伴',avatar_shape:'hexagon',avatar_color:'blue',skillNames:[]})
    expect(await call('configure', { model: '1' })).toHaveProperty('error')
    expect(await call('configure', { model: 'free:2', confirm: true })).toHaveProperty('error')
    await expect(call('configure', { model: '1', effort: 'unknown', confirm: true })).rejects.toThrow()
    expect(changed).not.toHaveBeenCalled()
    expect(await call('configure', { model: '1', effort: 'high', confirm: true })).toEqual({ ok: true })
    const selected = { configId: 'managed:1', modelName: 'Fixture', effort: 'high' }
    expect(changed.mock.calls[0][0].modelSelection.mainModel).toEqual(selected)
    expect((await storage.workbenchUi.getPartnerState(partner.id))?.composer.modelSelection.mainModel).toEqual(selected)
    const task = { text: '整理周报', nonce: crypto.randomUUID(), model: 'managed:1', tokens: [], effort: 'high', permission: 'review' }
    expect(await call('send', { ...task, effort: 'low' })).toHaveProperty('error')
    expect(await Promise.all([call('send', task), call('send', task)])).toEqual([{ ok: true }, { ok: true }])
    const previews = vi.spyOn(storage.aiRun, 'listLatestUserInputs')
    const snapshot = await call('snapshot')
    expect(snapshot).toMatchObject({ recent: { [partner.id]: { preview: task.text, createdAt: expect.any(Number) } } })
    expect(snapshot).toMatchObject({ model: selected, active: [{ controlled: true }] })
    expect((await service.openPartner({ partnerId: partner.id })).messages.filter(m => m.role === 'user')).toHaveLength(1)
    if (!('revision' in snapshot)) throw new Error('missing revision')
    expect(await call('snapshot', { revision: snapshot.revision })).toMatchObject({ unchanged: true })
    await call('snapshot', { before: Date.now() })
    expect(previews).toHaveBeenCalledTimes(1)
    if (!('active' in snapshot) || !snapshot.active) throw new Error('missing remote task')
    const run = snapshot.active[0].id
    expect(await call('viewed', { run })).toHaveProperty('error')
    await service['queueRunEvent'](run, { type: 'answer_completed', runId: run, text: '整理好了' })
    await service['queueRunEvent'](run, { type: 'run_completed', runId: run })
    const finished = await call('snapshot')
    expect(finished).toMatchObject({
      partners: [expect.objectContaining({ unreadRun: run, running: false })],
      messages: expect.arrayContaining([expect.objectContaining({ run, role: 'assistant' })])
    })
    await seedPartner(storage, 'other')
    expect(await call('viewed', { run, partner: 'other' })).toHaveProperty('error')
    await expect(remote.handle(account, 'phone', { op: 'viewed', partner: partner.id, run }, () => false))
      .rejects.toThrow('unpaired')
    expect(viewed).not.toHaveBeenCalled()
    expect(await call('viewed', { run })).toEqual({ ok: true })
    expect(viewed).toHaveBeenCalledOnce()
    expect((await storage.partner.latestUnreadRuns()).has(partner.id)).toBe(false)
  })

  it('restricts remote submissions and run controls to the signed-in managed session', async () => {
    const login = new AbortController(), other = new AbortController()
    let session = login.signal
    const { storage, service } = await createTestService({
      bindManagedModel: ({ configId, modelName }) => ({
        session,
        modelConfig: { id: configId, name: modelName, model_name: modelName,
          providerKind: 'openai-compatible', base_url: 'https://example.invalid', api_key: 'synthetic' }
      })
    })
    const partner = await seedPartner(storage)
    const submit = (configId: string) => service.submit({
      partnerId: partner.id, mainModel: { configId, modelName: 'model' },
      contentNodes: [{ kind: 'text', text: '移动端任务' }]
    }, 'remote')
    for (const id of ['custom', 'free:synthetic']) expect((await submit(id)).success).toBe(false)
    expect((await service.openPartner({ partnerId: partner.id })).messages).toHaveLength(0)
    const result = await submit('managed:1')
    expect(result.success).toBe(true)
    const runId = result.run!.id
    expect(service.isRemoteRun(runId, partner.id, login.signal)).toBe(true)
    expect(service.isRemoteRun(runId, 'other', login.signal)).toBe(false)
    expect(service.isRemoteRun(runId, partner.id, other.signal)).toBe(false)
    session = other.signal
    expect((await submit('managed:1')).success).toBe(false)
    login.abort()
    expect(service.isRemoteRun(runId, partner.id, login.signal)).toBe(false)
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
    const awaiting = service['requestApprovalBatch'](a.id, { ...approvalRequest(a.id, 'first'), source: undefined })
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
    expect((await setup.service.getPartnerSnapshot(partner.id))['activeRuns'].map(item => item.run.id))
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
        contentNodes: [{ kind: 'text', text: '不执行这条CubeBun消息' }]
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
    expect(setup.telemetry.track).toHaveBeenCalledTimes(1)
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
        input: '重启后只显示的CubeBun消息', createdAt: createdAt + 2,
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
      '重启后只显示的CubeBun消息'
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

    const controller = new AbortController()
    const cancelled = service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'cancel-before-auto-approval', controller.signal)
    )
    controller.abort()
    await expect(cancelled).resolves.toMatchObject({ accepted: false })
  })

  it('requires computer use consent even in full access and limits persistent grants to applications', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup, 'full_access')
    const service = setup.service
    for (const consent of [
      { kind: 'systemInput' },
      { kind: 'application', name: 'TextEdit', canRemember: true }
    ] as const) {
      const batchId = consent.kind
      const pending = service['requestApprovalBatch'](run.id, {
        runId: run.id,
        taskId: 'task',
        batchId,
        items: [{ ...approvalItem(batchId), toolName: 'cua_run_code', computerUse: consent }]
      })
      await waitForCondition(() =>
        setup.events.some(
          (event) => event.type === 'approval_batch_required' && event.batchId === batchId
        )
      )
      const decide = (remember: boolean) =>
        setup.service.decideApprovalBatch({
          runId: run.id,
          batchId,
          decisions: [
            { itemId: batchId, action: 'approve', ...(remember ? { remember: true } : {}) }
          ]
        })
      if (consent.kind === 'systemInput') expect((await decide(true)).success).toBe(false)
      expect((await decide(consent.kind === 'application')).success).toBe(true)
      const result = await pending
      expect(result.accepted && result.decisions[0].remember).toBe(
        consent.kind === 'application' ? true : undefined
      )
      expect((await decide(false)).success).toBe(false)
    }
  })

  it('accepts one unambiguous guidance decision for each computer permission and resumes the same run', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup, 'full_access')
    const service = setup.service
    for (const computerUse of [
      { kind: 'permissions', name: 'CubeBun电脑操作', accessibility: false, screenRecording: true },
      { kind: 'application', name: 'TextEdit', canRemember: true },
      { kind: 'systemInput' }
    ] as const) {
      const batchId = computerUse.kind
      const pending = service['requestApprovalBatch'](run.id, {
        runId: run.id,
        taskId: 'task',
        batchId,
        items: [{ ...approvalItem(batchId), toolName: 'cua_run_code', computerUse }]
      })
      await waitForCondition(() =>
        setup.events.some(
          (event) => event.type === 'approval_batch_required' && event.batchId === batchId
        )
      )
      const decide = (decision: Omit<AiApprovalBatchDecision, 'itemId'>) =>
        setup.service.decideApprovalBatch({
          runId: run.id,
          batchId,
          decisions: [{ itemId: batchId, ...decision }]
        })
      const message = '先不要操作。\n告诉我该怎么做。'
      const guide = { action: 'guide' as const, message }
      expect((await decide({ action: 'guide', message: '  ' })).success).toBe(false)
      expect((await decide({ action: 'approve', message })).success).toBe(false)
      expect((await decide({ ...guide, remember: true })).success).toBe(false)
      expect((await decide(guide)).success).toBe(true)
      await expect(pending).resolves.toEqual({
        accepted: true,
        decisions: [{ itemId: batchId, ...guide }]
      })
      expect((await decide(guide)).success).toBe(false)
      expect(
        setup.events.filter(
          (event) => event.type === 'approval_batch_decision' && event.batchId === batchId
        )
      ).toHaveLength(1)
      expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('running')
    }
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
    expect(setup.telemetry.track).toHaveBeenCalledTimes(1)
    await setup.service.decideApprovalBatch({
      runId: run.id,
      batchId: 'batch-1',
      decisions: [{ itemId: 'item-1', action: 'approve' }]
    })
    await expect(approvalPromise).resolves.toMatchObject({ accepted: true })
  })

  it('reports execution only while a main or background task is working', async () => {
    const pending = Promise.withResolvers<void>()
    let running = false
    const setup = await createTestService({
      autoStartRuns: true,
      onExecutionActivityChange: active => { running = active },
      resolveHumanRuntimeOverrides: async () => { await pending.promise; return undefined }
    })
    const run = await submitAiRun(setup)
    const service = setup.service
    const tasks = service['backgroundTasks']
    try {
      expect(running).toBe(true)
      const decision = service['requestApprovalBatch'](run.id, {
        runId: run.id, taskId: 'main', batchId: 'permission', items: [approvalItem('item')]
      })
      await waitForCondition(() => setup.events.some(event => event.type === 'approval_batch_required'))
      expect(running).toBe(false)
      for (const id of ['a', 'b']) {
        tasks.register({
          id, partnerId: run.partnerId, runId: run.id, ownerRunId: run.id, kind: 'subagent',
          name: id, status: 'running', createdAt: Date.now(), messages: []
        }, async () => { await tasks.finish(id, 'cancelled') })
      }
      tasks.update('a', { status: 'waiting_approval' })
      expect(running).toBe(true)
      await tasks.finish('b', 'cancelled')
      expect(running).toBe(false)
      tasks.update('a', { status: 'running' })
      expect(running).toBe(true)
      await tasks.finish('a', 'cancelled')
      expect(running).toBe(false)
      await setup.service.decideApprovalBatch({
        runId: run.id, batchId: 'permission', decisions: [{ itemId: 'item', action: 'approve' }]
      })
      await expect(decision).resolves.toMatchObject({ accepted: true })
      expect(running).toBe(true)
      await setup.service.cancelRun(run.id)
      expect(running).toBe(false)
    } finally {
      pending.resolve()
      await setup.service.disposeBackgroundTasks()
    }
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

  it('keeps child approval actionable after the parent finishes without reopening the parent', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const { service } = setup
    const decision = service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'background', new AbortController().signal)
    )
    await waitForCondition(async () =>
      (await setup.storage.aiRun.getRun(run.id))?.pendingApproval?.batchId === 'background')
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })

    const snapshot = await service.getPartnerSnapshot(run.partnerId)
    expect(snapshot.activeRuns).toEqual([])
    expect(snapshot.runs?.[0]).toMatchObject({
      run: { status: 'completed' },
      pendingApproval: { batchId: 'background', source: { childRunId: 'child-background' } }
    })
    const response = await service.decideApprovalBatch({
      runId: run.id,
      batchId: 'background',
      decisions: [{ itemId: 'item-background', action: 'reject' }]
    })
    expect(response.success).toBe(true)
    await expect(decision).resolves.toMatchObject({ accepted: true, decisions: [{ action: 'reject' }] })
    const saved = await setup.storage.aiRun.getRun(run.id)
    expect(saved?.status).toBe('completed')
    expect(saved?.pendingApproval).toBeUndefined()
  })

  it('expires orphaned child approvals on restart while retaining completed answers', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const { service, storage } = setup
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    const { taskId, batchId, items, source } = approvalRequest(run.id, 'orphan')
    await storage.aiRun.saveRun({
      ...run,
      status: 'completed',
      finalAnswer: '已交付',
      pendingApproval: {
        type: 'approval_batch_required', runId: run.id, taskId, batchId, items, source, createdAt: Date.now()
      },
      pendingInteraction: { kind: 'approval', interactionId: batchId, batchId, items, source }
    })
    await service.failInterruptedRuns()
    const restored = await storage.aiRun.getRun(run.id)
    expect(restored).toMatchObject({ status: 'completed', finalAnswer: '已交付' })
    expect(restored?.pendingApproval).toBeUndefined()
    expect(restored?.pendingInteraction).toBeUndefined()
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
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('running')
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
      status: 'running',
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

  it('delivers a real answer exactly once while an independent approval is open', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    await expect(service['requestUserQuestion'](run.id, {
      taskId: 'question-task',
      interactionId: 'question',
      toolCallId: 'question-tool',
      questions: [
        { id: 'choice-id', question: '选择输入', options: [{ id: 'option-id', label: '选项' }] },
        { id: 'detail-id', question: '补充说明' }
      ]
    })).resolves.toEqual({ accepted: true })
    const controller = new AbortController()
    const approval = service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'parallel', controller.signal))
    await waitForCondition(async () =>
      (await setup.storage.aiRun.getRun(run.id))?.pendingApproval?.batchId === 'parallel')
    expect((await setup.storage.aiRun.getRun(run.id))?.status).toBe('running')
    const answer = {
      runId: run.id,
      interactionId: 'question',
      answers: { answers: [
        { questionId: 'detail-id', selectedOptionIds: [], userText: '原样保留' },
        { questionId: 'choice-id', selectedOptionIds: ['option-id'], userText: '另加标题' }
      ] }
    }
    expect((await setup.service.submitHumanInteraction(answer)).success).toBe(true)
    expect((await setup.service.submitHumanInteraction(answer)).success).toBe(false)
    await waitForCondition(async () =>
      (await setup.storage.aiRun.getRun(run.id))?.pendingMessages?.length === 1)
    const saved = await setup.storage.aiRun.getRun(run.id)
    expect(saved?.pendingMessages?.[0]).toMatchObject({
      input: '选择输入\n选项，另加标题\n\n补充说明\n原样保留',
      source: { kind: 'question_reply', runId: run.id }
    })
    expect(saved?.pendingApproval?.batchId).toBe('parallel')
    controller.abort()
    await expect(approval).resolves.toMatchObject({ accepted: false })
  })

  it('advances after cancellation and never publishes an approval aborted during registration', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const { service, storage, events } = setup
    const controller = new AbortController()
    const first = service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'first', controller.signal)
    )
    const next = service['requestApprovalBatch'](run.id, approvalRequest(run.id, 'next'))
    await waitForCondition(async () =>
      (await storage.aiRun.getRun(run.id))?.pendingApproval?.batchId === 'first')
    controller.abort()
    await expect(first).resolves.toMatchObject({ accepted: false })
    expect((await storage.aiRun.getRun(run.id))?.pendingApproval?.batchId).toBe('next')

    const immediate = new AbortController()
    const cancelled = service['requestApprovalBatch'](
      run.id,
      approvalRequest(run.id, 'race', immediate.signal)
    )
    immediate.abort()
    await expect(cancelled).resolves.toMatchObject({ accepted: false })
    expect(events.filter(event => event.type === 'approval_batch_required')
      .map(event => event.batchId)).toEqual(['first', 'next'])
    expect((await service.cancelRun(run.id)).success).toBe(true)
    await expect(next).resolves.toMatchObject({ accepted: false })
    expect((await storage.aiRun.getRun(run.id))?.pendingApproval).toBeUndefined()
    expect((await service.decideApprovalBatch({
      runId: run.id,
      batchId: 'next',
      decisions: [{ itemId: 'item-next', action: 'approve' }]
    })).success).toBe(false)
  })

  it('wakes an idle partner when an outstanding question is answered', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    await service['requestUserQuestion'](run.id, {
      taskId: run.id, interactionId: 'idle-question', toolCallId: 'question-tool',
      questions: [{ id: 'q', question: '请确认' }]
    })
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    expect(setup.service.listPartnersNeedingHelp()).toEqual([run.partnerId])
    expect(service.hasActivePartnerRun(run.partnerId)).toBe(true)
    expect(service.hasActivePartnerRun('other-partner')).toBe(false)
    expect((await setup.service.submitHumanInteraction({
      runId: run.id, interactionId: 'idle-question',
      answers: { answers: [{ questionId: 'q', selectedOptionIds: [], userText: '已确认' }] }
    })).success).toBe(true)
    await waitForCondition(async () => (await setup.storage.aiRun.listRunsByPartner(run.partnerId))
      .some(candidate => candidate.originRunId === run.id))
    const resumed = (await setup.storage.aiRun.listRunsByPartner(run.partnerId)).find(candidate => candidate.originRunId === run.id)
    await waitForCondition(async () =>
      (await setup.storage.chatMessageLog.listByRun(resumed!.id)).some(record =>
        record.entry.kind === 'user' && record.entry.content.includes('已确认')))
    expect(resumed?.input).toBe('请确认\n已确认')
    const reply = (await setup.storage.chatMessageLog.listByRun(resumed!.id))
      .find(record => record.entry.kind === 'user')?.entry
    expect(reply).toMatchObject({ input: '请确认\n已确认', content: '请确认\n已确认' })
    const visible = (await setup.service.listPartnerMessages(run.partnerId))
      .find(message => message.inputSource === 'question_reply')
    expect(visible?.content).toBe('请确认\n已确认')
    expect(resumed?.conversationRunId).toBeUndefined()
    expect(setup.service.listPartnersNeedingHelp()).toEqual([])
  })

  it.each(['zh-CN', 'en'])('batches background results once with a Chinese model message and %s display', async (locale) => {
    const previous = getAppRuntime()
    initializeAppRuntime([locale])
    onTestFinished(() => initializeAppRuntime([previous.locale]))
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    const registry = service['backgroundTasks']
    const owner = { partnerId: run.partnerId, runId: run.id, ownerRunId: run.id }
    registry.register({
      ...owner, id: 'check', kind: 'subagent', name: '查验', status: 'running',
      createdAt: Date.now(), messages: []
    }, () => {})
    registry.register({
      ...owner, id: 'paint', kind: 'subagent', name: '墨汁鲸', status: 'running',
      createdAt: Date.now(), messages: []
    }, () => {})
    await registry.finish('check', 'completed', {
      messages: [{ id: 'check-result', kind: 'result', text: '查验完毕' }]
    })
    const paintPath = path.join(setup.workspaceRoot, 'paint.png')
    await registry.finish('paint', 'completed', {
      messages: [{ id: 'paint-result', kind: 'result', text: '绘制完毕' }],
      artifacts: [{ kind: 'file', capability: 'image', operation: 'created', path: paintPath, fileName: 'paint.png' }]
    })
    await expect(registry.finish('check', 'completed')).resolves.toBeUndefined()
    await waitForCondition(async () =>
      (await setup.storage.aiRun.getRun(run.id))?.pendingMessages?.length === 2)
    const queued = setup.events.flatMap(event =>
      event.type === 'run_input_queued' ? [event.message] : [])
    expect(queued.map(message => [message.role, message.inputTaskId])).toEqual([
      ['user', 'check'], ['user', 'paint']
    ])
    const staged = setup.storage.aiRun.listBackgroundInputs(run.partnerId)
    expect(staged.map(({ input }) => input.source?.taskId)).toEqual(['check', 'paint'])
    // Both child results have arrived, but the user has sent only one message and the main run is active.
    const tracked = vi.mocked(setup.telemetry.track).mock.calls
    expect(tracked.map(([event]) => event)).toEqual(['message_submitted'])
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    expect(tracked.map(([event]) => event)).toEqual(['message_submitted', 'run_finished'])
    expect(tracked[1][1]).toMatchObject({ outcome: 'completed', runId: tracked[0][1].runId })
    const runs = await setup.storage.aiRun.listRunsByPartner(run.partnerId)
    expect(runs.filter(candidate => candidate.status === 'running')).toHaveLength(1)
    const transcript = await setup.storage.chatMessageLog.list(run.partnerId)
    const outputs = transcript.flatMap(({ entry }) => entry.kind === 'task_receipt'
      ? [entry.content] : [])
    expect(outputs).toHaveLength(2)
    expect(outputs[0]).toBe('子 agent「查验」已完成，交付如下。\n\n查验完毕')
    expect(outputs[1]).toContain('子 agent「墨汁鲸」已完成，交付如下。\n\n绘制完毕')
    expect(outputs[1]).toContain(`[paint.png](<${pathToFileURL(paintPath).href}>)`)
    const visible = (await service.listPartnerMessages(run.partnerId))
      .filter(message => message.inputSource === 'subagent')
    const display = locale === 'en' ? [
      'Subagent “查验” is complete.\n\n查验完毕',
      `Subagent “墨汁鲸” is complete.\n\n绘制完毕\n\n[paint.png](<${pathToFileURL(paintPath).href}>)`
    ] : outputs
    expect(queued.map(message => message.content)).toEqual(display)
    expect(visible.map(message => message.content)).toEqual(display)
    expect(visible.map(message => [message.role, message.inputTaskId])).toEqual([
      ['user', 'check'], ['user', 'paint']
    ])
    expect(setup.storage.aiRun.listBackgroundInputs(run.partnerId)).toHaveLength(0)
  })

  it('keeps terminal output after a stop, records natural completion, and interrupts work on exit', async () => {
    const setup = await createTestService({ withCache: true })
    const run = await submitAiRun(setup)
    const service = setup.service
    const registry = service['backgroundTasks']
    const owner = { partnerId: run.partnerId, runId: run.id, ownerRunId: run.id }
    const registerTerminal = (id: string, status: 'completed' | 'cancelled') =>
      registry.register({
        ...owner, id, kind: 'terminal', name: '终端', status: 'running',
        createdAt: Date.now(), messages: []
      }, async () => { await registry.finish(id, status) })
    registerTerminal('close', 'cancelled')
    registerTerminal('natural', 'completed')
    registerTerminal('exit', 'cancelled')
    const output = '日志'.repeat(7500)
    registry.appendOutput('close', output)
    const request = { partnerId: run.partnerId, taskId: 'close' }
    expect(await service.terminateBackgroundTask(request)).toBe(true)
    expect(await service.terminateBackgroundTask(request)).toBe(false)
    const first = await service.readBackgroundOutput({ ...request, offset: 0 })
    const next = await service.readBackgroundOutput({ ...request, offset: first.nextOffset })
    expect(first.hasMore).toBe(true)
    expect(next.hasMore).toBe(false)
    expect(first.output + next.output).toBe(output)
    expect(await service.terminateBackgroundTask({ ...request, taskId: 'natural' })).toBe(false)
    expect(setup.storage.aiRun.listBackgroundInputs(run.partnerId).map(({ input }) => input.source?.taskId)).toEqual(['close'])
    await waitForCondition(async () =>
      (await setup.storage.aiRun.getRun(run.id))?.pendingMessages?.some(message => message.source?.taskId === 'close') === true)
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    const notice = '用户已终止终端任务（terminalId=close）。'
    const transcript = await setup.storage.chatMessageLog.list(run.partnerId)
    expect(transcript.find(({ entry }) => entry.kind === 'task_receipt' && entry.context.source === 'termination')?.entry)
      .toMatchObject({ input: notice, content: notice })
    const visible = (await service.listPartnerMessages(run.partnerId)).find(message => message.inputTaskId === 'close')
    expect(visible).toMatchObject({ role: 'user', inputSource: 'termination', content: notice })
    service.beginShutdown()
    await service.flushInterruptedRuns()
    await service.disposeBackgroundTasks()
    expect(service.listBackgroundTasks(run.partnerId).find(task => task.id === 'exit')?.status).toBe('interrupted')
    expect(setup.storage.aiRun.listBackgroundInputs(run.partnerId)
      .some(({ input }) => input.source?.taskId === 'exit')).toBe(false)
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
    const otherPartner = await seedPartner(setup.storage, 'partner-2')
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

  it('streams visible deltas immediately and reads the live draft between periodic saves', async () => {
    const setup = await createTestService()
    const { service, storage, events } = setup
    const { id: runId, partnerId } = await submitAiRun(setup)
    const send = (text: string) => service['queueRunEvent'](runId, {
      type: 'assistant_brain_stream_delta', runId, roundId: 'round', text, createdAt: Date.now()
    })
    const save = vi.spyOn(storage.aiRun, 'saveRun')
    vi.useFakeTimers()
    try {
      await service['queueRunEvent'](runId, {
        type: 'llm_stream_delta', runId, callId: 'call', caller: 'human.brain',
        chunkIndex: 1, text: '甲', internal: true, createdAt: Date.now()
      })
      await send('甲')
      vi.advanceTimersByTime(499)
      await send('乙')
      const opened = await service.openPartner({ partnerId })
      expect(opened.messages.at(-1)?.content).toBe('甲乙')
      expect(opened.activeRuns[0].run.partialAnswer).toBe('甲乙')
      expect((await service.getPartnerRunSummaries(partnerId)).runs[0].run.partialAnswer).toBe('甲乙')
      expect((await service.getPartnerSnapshot(partnerId)).messages.at(-1)?.content).toBe('甲乙')
      expect(events.map(event => event.type)).toEqual([
        'assistant_brain_stream_delta', 'assistant_brain_stream_delta'
      ])
      expect(save).not.toHaveBeenCalled()
      expect((await storage.aiRun.getRun(runId))?.partialAnswer).toBe('')
      vi.advanceTimersByTime(1)
      expect(save).toHaveBeenCalledTimes(1)
      expect((await storage.aiRun.getRun(runId))?.partialAnswer).toBe('甲乙')
      await send('丙')
      expect(opened.activeRuns[0].run.partialAnswer).toBe('甲乙')
      await service['queueRunEvent'](runId, {
        type: 'assistant_brain_stream_classified', runId, roundId: 'round', role: 'thought', createdAt: Date.now()
      })
      expect(await storage.aiRun.getRun(runId)).toMatchObject({
        partialAnswer: '甲乙丙', partialAnswerRole: 'thought'
      })
      await send('丁')
      expect((await service.openPartner({ partnerId })).activeRuns[0].run).toMatchObject({
        partialAnswer: '甲乙丙丁', partialAnswerRole: 'thought'
      })
      await service['queueRunEvent'](runId, {
        type: 'assistant_brain_stream_reset', runId, roundId: 'round', createdAt: Date.now()
      })
      vi.advanceTimersByTime(1000)
      expect(save).toHaveBeenCalledTimes(3)
      expect(await storage.aiRun.getRun(runId)).toMatchObject({
        partialAnswer: '', partialAnswerRole: 'answer'
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('coalesces progress timestamps per run while preserving ordered events and immediate state changes', async () => {
    const setup = await createTestService()
    const { service, storage, events } = setup
    const first = await submitAiRun(setup)
    const otherPartner = await seedPartner(storage, 'partner-2')
    const second = await service.submit({
      partnerId: otherPartner.id, contentNodes: [{ kind: 'text', text: '另一个任务' }], mainModel: first.mainModel
    })
    const otherId = second.run!.id
    const runId = first.id
    const save = vi.spyOn(storage.aiRun, 'saveRun')
    vi.useFakeTimers()
    try {
      const progress: AiRunEvent[] = [
        { type: 'tool_call_started', runId, toolCallId: 't', toolName: 'file_read', input: {}, createdAt: Date.now() },
        { type: 'tool_call_result', runId, toolCallId: 't', toolName: 'file_read', completedAt: Date.now() },
        { type: 'activity', runId, activityId: 'a', actionType: 'text_file_read', status: 'completed', summary: '已读取', createdAt: Date.now() }
      ]
      vi.advanceTimersByTime(10)
      const updatedAt = Date.now()
      for (const event of progress) await service['queueRunEvent'](runId, event)
      expect(events).toEqual(progress)
      expect(save).not.toHaveBeenCalled()
      vi.advanceTimersByTime(100)
      await service['queueRunEvent'](otherId, { type: 'answer_token', runId: otherId, token: '独立草稿' })
      vi.advanceTimersByTime(400)
      expect(save).toHaveBeenCalledTimes(1)
      expect((await storage.aiRun.getRun(runId))?.updatedAt).toBe(updatedAt)
      expect((await storage.aiRun.getRun(otherId))?.partialAnswer).toBe('')
      await service['queueRunEvent'](otherId, { type: 'run_cancelled', runId: otherId })
      expect(await storage.aiRun.getRun(otherId)).toMatchObject({ status: 'cancelled', partialAnswer: '独立草稿' })
      await service['queueRunEvent'](runId, progress[0])
      await service['queueRunEvent'](runId, {
        type: 'approval_batch_required', runId, taskId: 'task', batchId: 'batch',
        items: [approvalItem('t')], createdAt: Date.now()
      })
      expect(await storage.aiRun.getRun(runId)).toMatchObject({
        status: 'waiting_approval', pendingApproval: { batchId: 'batch' }
      })
      vi.advanceTimersByTime(1000)
      expect(save).toHaveBeenCalledTimes(3)
    } finally {
      vi.useRealTimers()
    }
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
          description: '输出问候语',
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

  async function createServiceWithCompletedRun() {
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
    return service
  }

  it('completed-run-message-log-is-restored-through-session-snapshot', async () => {
    const service = await createServiceWithCompletedRun()
    const snapshot = await service.getPartnerSnapshot('partner-1')

    expect(snapshot.activeRuns).toEqual([])
    expect(snapshot.runs).toHaveLength(1)
    expect(snapshot.runs?.[0].run.status).toBe('completed')
    expect(snapshot.runs?.[0].messageLogRecords).toHaveLength(4)
    expect(snapshot.runs?.[0].messageLogRecords?.[2].entry).toMatchObject({
      kind: 'assistant',
      content: '先检索资料'
    })
  })

  it('reads the latest 50 run summaries together and keeps ordered main-session records only', async () => {
    const { service, storage } = await createTestService()
    const { id: partnerId } = await seedPartner(storage)
    for (let i = 1; i <= 51; i++) {
      await seedAiTurn(storage, {
        runId: `run-${i}`,
        userMessageId: `user-${i}`,
        assistantMessageId: `answer-${i}`,
        userContent: 'hello',
        createdAt: i
      })
    }
    const [child] = storage.subagent.enqueue(partnerId, [{ name: 'helper', instruction: 'check' }])
    const log = storage.chatMessageLog
    const append = (runId: string, subagentId?: string) =>
      log.appendBatch({
        partnerId, runId, subagentId,
        entries: [{ kind: 'annotation', eventType: 'thinking_started', payload: {} }]
      })
    await append('run-51')
    await append('run-50')
    await append('run-51', child.agentId)
    await append('run-51')
    const batch = vi.spyOn(log, 'listByPartnerRunIds')
    const single = vi.spyOn(log, 'listByRun')
    const { runs } = await service.getPartnerRunSummaries(partnerId)
    expect(batch).toHaveBeenCalledTimes(1)
    expect(runs.map(({ run }) => run.id)).toEqual(Array.from({ length: 50 }, (_, i) => `run-${51 - i}`))
    expect(runs.slice(0, 3).map(r => r.messageLogRecords?.map(m => m.seq))).toEqual([[1, 3], [2], []])
    const full = await service.getPartnerSnapshot(partnerId)
    expect(full.runs).toHaveLength(51)
    expect(full.runs?.at(-1)).toEqual(runs[0])
    expect(single).not.toHaveBeenCalled()
  })

  it('completed-run-message-log-is-restored-through-run-summaries', async () => {
    const service = await createServiceWithCompletedRun()
    const summaries = await service.getPartnerRunSummaries('partner-1')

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
      type: 'assistant_brain_stream_delta', runId: run.id, roundId: 'round',
      text: '已有输出', createdAt: Date.now()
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
    await setup.service.failInterruptedRuns()
    expect(setup.telemetry.track).toHaveBeenCalledExactlyOnceWith('run_finished', expect.objectContaining({
      outcome: 'failed', failureCode: 'process_interrupted', failureStage: 'recovery'
    }), expect.any(String))
  })

  it('keeps the last human input editable after a failed task wakes a continuation', async () => {
    const setup = await createTestService()
    const run = await submitAiRun(setup)
    const service = setup.service
    const { partnerId } = run
    service['backgroundTasks'].register({
      id: 'check', kind: 'subagent', name: '核对', status: 'running', partnerId,
      runId: run.id, ownerRunId: run.id, createdAt: Date.now(), messages: []
    }, () => {})
    await service['backgroundTasks'].finish('check', 'failed', {
      messages: [{ id: 'error', kind: 'result', text: '找不到原视频' }]
    })
    await waitForCondition(async () =>
      (await setup.storage.aiRun.getRun(run.id))?.pendingMessages?.length === 1)
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    const receipt = (await service.listPartnerMessages(partnerId)).find(m => m.inputTaskId === 'check')!
    expect(receipt.role).toBe('user')
    expect(receipt.content).toContain('找不到原视频')
    await service['queueRunEvent'](receipt.runId!, { type: 'run_completed', runId: receipt.runId! })
    expect((await service.retractLatestTurn({ partnerId, userMessageId: receipt.id })).success).toBe(false)
    const edited = await service.retractLatestTurn({ partnerId, userMessageId: run.userMessageId })
    expect(edited.success).toBe(true)
    expect(edited.messages).toEqual([])
  })

  it('preserves a late receipt from an unrelated turn when editing the latest user message', async () => {
    const setup = await createTestService()
    await seedPartner(setup.storage)
    const service = setup.service
    const partnerId = 'partner-1'
    for (const id of ['older', 'latest']) {
      await seedAiTurn(setup.storage, {
        runId: id, userMessageId: id + '-user', assistantMessageId: id + '-assistant',
        userContent: id, assistantContent: 'done', createdAt: id === 'older' ? 10 : 20
      })
    }
    const registry = service['backgroundTasks']
    registry.register({
      id: 'late', kind: 'terminal', name: '终端', status: 'running', partnerId,
      runId: 'older', ownerRunId: 'older', createdAt: 12, messages: []
    }, async () => { await registry.finish('late', 'cancelled') })
    await service.terminateBackgroundTask({ partnerId, taskId: 'late' })
    const edited = await service.retractLatestTurn({ partnerId, userMessageId: 'latest-user' })
    expect(edited.success).toBe(true)
    expect(edited.messages.map(m => m.id)).toEqual([
      'older-user', 'older-assistant', 'background-termination-late'
    ])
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

  it('clear-partner-context-explains-which-background-work-blocks-it', async () => {
    const setup = await createTestService({ withCache: true })
    const run = await submitAiRun(setup)
    const service = setup.service
    const partnerId = run.partnerId
    // 主任务运行中
    expect((await service.clearPartnerContext(partnerId)).error).toBe(
      '当前伙伴正在执行任务，请等待任务结束后再清空消息记录。'
    )
    const idle = await createTestService({ withCache: true })
    await seedPartner(idle.storage)
    const idleService = idle.service
    const registry = idleService['backgroundTasks']
    const owner = { partnerId: 'partner-1', runId: 'idle-run', ownerRunId: 'idle-run' }
    const register = (id: string, kind: 'terminal' | 'subagent') =>
      registry.register({
        ...owner, id, kind, name: kind === 'terminal' ? '终端' : '小伙伴', status: 'running',
        createdAt: Date.now(), messages: []
      }, async () => { await registry.finish(id, 'cancelled') })
    const blocked = async () => (await idleService.clearPartnerContext('partner-1')).error

    // 只有终端在运行（只统计活跃状态）
    register('terminal-1', 'terminal')
    expect(await blocked()).toBe('该伙伴还有 1 个终端正在运行，请先关闭终端后再清空消息记录。')
    register('terminal-2', 'terminal')
    register('terminal-off', 'terminal')
    await registry.finish('terminal-off', 'completed')
    expect(await blocked()).toBe('该伙伴还有 2 个终端正在运行，请先关闭终端后再清空消息记录。')

    // 终端和子任务都在运行
    register('child-1', 'subagent')
    expect(await blocked()).toBe(
      '该伙伴还有 2 个终端和 1 个小伙伴的任务尚未结束，请先关闭终端并终止小伙伴后再清空消息记录。'
    )
    await registry.finish('terminal-1', 'completed')
    await registry.finish('terminal-2', 'cancelled')
    expect(await blocked()).toBe('该伙伴还有 1 个小伙伴的任务尚未结束，请先终止小伙伴后再清空消息记录。')
    registry.register({
      ...owner, id: 'child-2', name: '排队项', kind: 'subagent', status: 'queued',
      createdAt: Date.now(), messages: []
    }, () => {})
    expect(await blocked()).toBe('该伙伴还有 2 个小伙伴的任务尚未结束，请先终止小伙伴后再清空消息记录。')
    await registry.finish('child-2', 'cancelled')

    // 子任务结束后恢复可清空
    await registry.finish('child-1', 'completed')
    // 小伙伴结束后还有一次文件收尾，收尾完成即可清空
    await waitForCondition(() => !idleService.hasPartnerFilesInUse('partner-1'))
    expect((await idleService.clearPartnerContext('partner-1')).success).toBe(true)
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
            retainedUserMessages: [],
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
            retainedUserMessages: [],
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
  const opaqueId = expect.stringMatching(/^[0-9a-f-]{36}$/)

  it('counts both accepted sends, with separate and correlated run outcomes', async () => {
    const setup = await createTestService()
    const capture = vi.spyOn(setup.telemetry, 'captureRunModel')
      .mockReturnValueOnce({ modelSource: 'managed', modelRef: '7' })
      .mockReturnValue({ modelSource: 'managed', modelRef: '8' })
    const run = await submitAiRun(setup)
    const calls = vi.mocked(setup.telemetry.track).mock.calls
    const first = calls[0][1] as { runId: string }
    expect(setup.telemetry.track).toHaveBeenCalledWith('message_submitted', {
      runId: opaqueId, model: { modelSource: 'managed', modelRef: '7' }
    }, opaqueId)
    expect(first.runId).not.toBe(run.id)
    const queue = await setup.service.submit({
      partnerId: 'partner-1',
      contentNodes: [{ kind: 'text', text: 'queued' }],
      preference: 'local_sources_strict',
      mainModel: { configId: 'mock-config', modelName: 'mock-model' }
    })
    expect(queue).toMatchObject({ success: true, queued: true })
    expect(setup.telemetry.track).toHaveBeenLastCalledWith('message_submitted', {
      model: { modelSource: 'managed', modelRef: '8' }
    }, opaqueId)
    const service = setup.service
    await service['queueRunEvent'](run.id, { type: 'llm_request_state', runId: run.id, callId: 'request-1', requesting: false, createdAt: Date.now() })
    expect(setup.telemetry.track).toHaveBeenCalledTimes(2)
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    await service['queueRunEvent'](run.id, { type: 'run_completed', runId: run.id })
    expect(setup.telemetry.track).toHaveBeenCalledTimes(3)
    expect(capture).toHaveBeenCalledTimes(3)
    expect(setup.telemetry.track).toHaveBeenLastCalledWith('run_finished', {
      runId: first.runId, outcome: 'completed', model: { modelSource: 'managed', modelRef: '7' }
    }, opaqueId)
    expect(calls[2][2]).not.toBe(first.runId)
  })

  it('records the free execution ID from a real run with only an aged numeric catalog on disk', async () => {
    const executionId = '9007199254740993'
    const label = 'GLM-4.7 Flash'
    const origin = 'https://api.cubebun.com'
    const configId = toFreeModelConfigId(executionId)
    const llmModels: string[] = []
    vi.stubEnv('NCURATOR_APP_SECRET_DESKTOP', 'synthetic-chat-run-telemetry-key')
    const setup = await createTestService({
      autoStartRuns: true,
      packagedTelemetry: true,
      llmDriver: {
        chatTools: async (config) => {
          llmModels.push(config.cfg.model_name)
          return { message: new AIMessage('The test is complete.'), finishReason: 'stop' }
        }
      }
    })
    const folder = path.join(path.dirname(setup.workspaceRoot), 'user-data')
    await mkdir(folder)
    await writeFile(path.join(folder, 'zh-CN-free-models-catalog.json'), JSON.stringify({
      schemaVersion: 4,
      fetchedAt: Date.now() - 2 * FREE_MODEL_CATALOG_TTL_MS,
      updatedAt: null,
      models: [{
        id: executionId, executionId, modelName: executionId, providerKind: 'openai-compatible',
        label, description: '', capabilities: ['text'],
        iconUrl: 'https://cubebun.com/llm/zhipu.png', baseUrl: origin + '/api/v2/free', apiKey: ''
      }]
    }))
    const catalog = new FreeModelCatalogService()
    const singleton = vi.spyOn(FreeModelCatalogService, 'getInstance').mockReturnValue(catalog)
    const token = `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 5400 })).toString('base64url')}.signature`
    seedFreeModelToken(token, origin)
    const posts: Array<Record<string, string>> = []
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (url, init) => {
      expect(String(url)).toBe(origin + '/api/telemetry/events')
      posts.push(JSON.parse(String(init?.body)))
      return Response.json({ accepted: true }, { status: 202 })
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      expect(catalog.findEntryById(executionId)).toBeNull()
      await seedPartner(setup.storage)
      const submitted = await setup.service.submit({
        partnerId: 'partner-1', contentNodes: [{ kind: 'text', text: '生成测试回答' }],
        preference: 'local_sources_strict', mainModel: { configId, modelName: executionId }
      })
      expect(submitted.success).toBe(true)
      await waitForCondition(() => setup.events.some(event => event.type === 'run_completed'))
      await setup.telemetry.flush()
      // Replaying a completed run after successful delivery must not enqueue a second terminal event.
      const runId = submitted.run!.id
      await setup.service['queueRunEvent'](runId, { type: 'run_completed', runId })
      await setup.telemetry.flush()
      expect(llmModels).toEqual([executionId])
      expect(fetchMock.mock.calls.map(([url]) => String(url))).toEqual([
        origin + '/api/telemetry/events', origin + '/api/telemetry/events'
      ])
      expect(posts).toMatchObject([
        { eventName: 'message_submitted', runId: opaqueId, modelSource: 'free' },
        { eventName: 'run_finished', runId: posts[0]?.runId, outcome: 'completed',
          modelSource: 'free', modelRef: executionId }
      ])
      expect(posts[0]).not.toHaveProperty('modelRef')
      expect(JSON.stringify(posts)).not.toContain(label)
    } finally {
      await setup.telemetry.dispose()
      singleton.mockRestore()
    }
  })

  it.each(['run_failed', 'run_cancelled'] as const)('classifies %s without claiming an unresolved free model ID', async type => {
    const setup = await createTestService()
    const model = { modelSource: 'free' as const, modelRef: '7' }
    vi.spyOn(setup.telemetry, 'captureRunModel').mockReturnValueOnce(model).mockReturnValue({ modelSource: 'managed' })
    const run = await submitAiRun(setup)
    const service = setup.service
    const event: AiRunEvent = type === 'run_failed'
      ? { type, runId: run.id, source: 'provider', code: 'llm_request_failed', message: 'private diagnostic sentinel' }
      : { type, runId: run.id }
    await service['queueRunEvent'](run.id, event)
    const metadata = type === 'run_failed'
      ? { outcome: 'failed', failureCode: 'llm_request_failed', failureStage: 'model' }
      : { outcome: 'cancelled' }
    expect(setup.telemetry.track).toHaveBeenLastCalledWith('run_finished', {
      ...metadata, model: { modelSource: 'free' }, runId: opaqueId
    }, opaqueId)
    expect(JSON.stringify(vi.mocked(setup.telemetry.track).mock.calls)).not.toContain('private diagnostic sentinel')
  })
})
