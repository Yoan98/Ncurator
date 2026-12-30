import { createSqliteTranscript } from './human/memory/sqliteTranscript'
import type { LlmRuntimeConfig } from '../../../shared/types'
import type { AiRunContext, AiRunDeps, AiRunStartPayload, CancelledError } from './types'
import { createAiLlmExecutor } from './llmExecutor'
import { buildReferenceScope } from './human/prompts/referenceScope'
import { getAiRuntimePlatform } from './utils/platform'
import { normalizeSelectedReferences } from './utils/runContext'
import { KB_INDEXING_IN_PROGRESS_ERROR } from './human/tools/kb/retrievalTools'
import type { AiExecutionPermission, AiPreference } from '../../../shared/types'
import { isFreeModelConfigId } from '../../../shared/freeModels'
import { acquireRunFile } from './run/fileLease'
import { FreeModelCatalogService } from '../llm/FreeModelCatalogService'
import { isManagedModelConfigId } from '../officialApi/managedModel'
import { BackgroundTasks } from './run/BackgroundTasks'
import { EngineTask } from './run/AiRunResourceManager'

const normalizeAiPreference = (value: unknown): AiPreference =>
  value === 'local_sources_relaxed' || value === 'local_sources_strict' ? value : 'default'

const normalizeExecutionPermission = (
  value: AiExecutionPermission | undefined
): AiExecutionPermission => (value === 'full_access' ? 'full_access' : 'review')

export const createAiRunContext = (payload: AiRunStartPayload, deps: AiRunDeps): AiRunContext => {
  const ownerRunId = payload.ownerRunId || payload.runId
  const backgroundTasks = deps.backgroundTasks ?? new BackgroundTasks()
  const engineTask = deps.engineTask ??
    new EngineTask(payload.runId, backgroundTasks, payload.partnerId, ownerRunId)
  const signal = deps.abortSignal
    ? AbortSignal.any([engineTask.signal, deps.abortSignal])
    : engineTask.signal
  const checkCancelled = () => {
    if (signal.aborted || deps.isCancelled()) {
      const e = new Error('已取消') as CancelledError
      e.code = 'CANCELLED'
      throw e
    }
  }

  const workspaceRoots = payload.workspaceRoots
    .map((rootPath) => String(rootPath || '').trim())
    .filter(Boolean)
  const normalizedReferences = normalizeSelectedReferences(payload.selectedReferences)
  const platform = getAiRuntimePlatform()
  const preference = normalizeAiPreference(payload.preference)
  const executionPermission = normalizeExecutionPermission(payload.executionPermission)

  const freeCatalog = FreeModelCatalogService.getInstance()

  const getModelConfig = async (
    selection: typeof payload.mainModel,
    label: string
  ): Promise<LlmRuntimeConfig> => {
    const configId = String(selection?.configId || '').trim()
    const modelName = String(selection?.modelName || '').trim()
    if (!configId || !modelName) {
      throw new Error(`请先选择${label}`)
    }
    if (isManagedModelConfigId(configId)) throw new Error('请重新登录CubeBun后再发送')
    if (isFreeModelConfigId(configId)) {
      const freeCfg = await freeCatalog.resolveRuntimeConfig(
        configId, modelName, payload.parentToolCallId ? undefined : deps.onFreeModelResolved
      )
      if (!freeCfg) throw new Error(`${label}对应的免费模型不可用，请重新选择`)
      return freeCfg
    }
    const cfg = await deps.llmStore.getById(configId)
    if (!cfg) throw new Error(`${label}对应的大模型配置不存在，请重新选择`)
    return {
      ...cfg,
      model_name: modelName,
      ...(selection?.effort && { effort: selection.effort })
    } satisfies LlmRuntimeConfig
  }

  const getRequestedConfig = async () =>
    deps.modelConfig || (await getModelConfig(payload.mainModel, '主模型'))
  let requestedConfigPromise: ReturnType<typeof getRequestedConfig> | undefined

  const loadRequestedConfig = async () => {
    requestedConfigPromise ||= getRequestedConfig()
    return await requestedConfigPromise
  }

  const llmExecutor = createAiLlmExecutor({
    eventCtx: {
      runId: payload.runId,
      sendEvent: deps.sendEvent,
      recordLlmIo: deps.recordLlmIo,
      abortSignal: deps.abortSignal
    },
    defaultStreamingMode: deps.defaultStreamingMode,
    getConfig: loadRequestedConfig,
    saveConfig: async () => undefined,
    checkCancelled,
    abortSignal: deps.abortSignal,
    driver: deps.llmDriver
  })

  const resolveChatTools = (): AiRunContext['chatTools'] =>
    deps.chatToolsWrapper ? deps.chatToolsWrapper(llmExecutor.chatTools) : llmExecutor.chatTools

  const touchedPaths = new Set<string>()
  const transcript = createSqliteTranscript(
    deps.chatMessageLogStore,
    {
      partnerId: payload.partnerId,
      subagentId: payload.subagentId
    },
    payload.runId
  )
  const receipts = new Map<string, Set<() => void>>()
  const appendMessageLog: AiRunContext['appendMessageLog'] = async (entries, options) => {
    await transcript.append(entries, options)
    for (const entry of entries) {
      if (entry.kind === 'tool') receipts.get(entry.toolCallId)?.forEach(release => release())
    }
  }
  const loadMessageLog = transcript.load

  return {
    backgroundTasks,
    resolveDocumentCli: deps.resolveDocumentCli,
    renderWordPreview: deps.renderWordPreview,
    engineTask,
    waitForToolReceipt: (toolCallId, signal) => new Promise<void>((resolve) => {
      if (signal.aborted) return resolve()
      const awaiting = receipts.get(toolCallId) ?? new Set<() => void>()
      const done = () => {
        awaiting.delete(done)
        if (!awaiting.size) receipts.delete(toolCallId)
        signal.removeEventListener('abort', done)
        resolve()
      }
      awaiting.add(done)
      receipts.set(toolCallId, awaiting)
      signal.addEventListener('abort', done, { once: true })
    }),
    startSubagents: deps.startSubagents ?? (async () => {
      throw new Error('当前运行不支持派发')
    }),
    ownerRunId,
    listAgents: () => deps.subagentStore.list(payload.partnerId),
    isSubagent: Boolean(payload.parentToolCallId),
    sideChat: Boolean(deps.sideOwnerId),
    partnerOwnerId: deps.sideOwnerId,
    readChatHistory:
      deps.sideOwnerId || payload.parentToolCallId
        ? undefined
        : (args) => deps.chatMessageLogStore.history.read(payload.partnerId, args),
    acquireFile: (sourcePath) => acquireRunFile(payload.runId, sourcePath),
    runId: payload.runId,
    partnerId: payload.partnerId,
    userMessageId: payload.userMessageId,
    partnerName: payload.partnerName,
    workspaceRoots,
    runStartedAt: Date.now(),
    platform,
    preference,
    executionPermission,
    contentNodes: payload.contentNodes,
    humanRuntimeOverrides: deps.humanRuntimeOverrides,
    referenceScope: buildReferenceScope({
      contentNodes: payload.contentNodes,
      selectedReferences: normalizedReferences,
      attachments: payload.attachments
    }),
    checkCancelled,
    hasPendingUserMessages: () => deps.hasPendingUserMessages?.() === true,
    waitForPendingUserMessageSubmissions: async () => {
      await deps.waitForPendingUserMessageSubmissions?.()
    },
    abortSignal: signal,
    chatStructured: llmExecutor.chatStructured,
    chatText: llmExecutor.chatText,
    chatMessages: llmExecutor.chatMessages,
    chatTools: resolveChatTools(),
    sendEvent: deps.sendEvent,
    recordLlmIo: deps.recordLlmIo,
    recordContextBudget: payload.parentToolCallId ? undefined : deps.recordContextBudget,
    requestApprovalBatch: deps.requestApprovalBatch,
    requestUserQuestion:
      deps.requestUserQuestion ||
      (async () => ({
        accepted: false as const,
        error: '当前运行不支持用户提问'
      })),
    getLlmConfig: loadRequestedConfig,
    browserUseService:
      deps.browserUseService && payload.parentToolCallId
        ? {
            ...deps.browserUseService,
            createTab: (ownerId) => deps.browserUseService!.createTab(ownerId),
            ensureAutomationTab: (ownerId) => deps.browserUseService!.ensureAutomationTab(ownerId),
            getActiveTabId: () => deps.browserUseService!.getActiveTabId(),
            listTabs: (ownerId) => deps.browserUseService!.listTabs(ownerId),
            run: (request) =>
              deps.browserUseService!.run({
                ...request,
                executionScope: payload.runId,
                background: true
              }),
            navigate: (url, tabId) => deps.browserUseService!.navigate(url, tabId)
          }
        : deps.browserUseService,
    webCrawlerService: deps.webCrawlerService,
    scheduledTaskService: deps.scheduledTaskService,
    partnerMemory: deps.partnerMemory,
    userSkillService: deps.userSkillService,
    appendMessageLog,
    loadMessageLog,
    writeFileChange: async (input) => {
      const result = await deps.aiFileChangeService.sessions.write(
        deps.sideOwnerId ?? payload.partnerId,
        ownerRunId,
        input
      )
      touchedPaths.add(result.record.path)
      return result
    },
    getFileChangeSession: async (sourcePath) =>
      await deps.aiFileChangeService.sessions.read(
        deps.sideOwnerId ?? payload.partnerId,
        ownerRunId,
        sourcePath
      ),
    finalizeRunFileChanges: async () =>
      await deps.aiFileChangeService.sessions.finalize(
        deps.sideOwnerId ?? payload.partnerId,
        ownerRunId
      ),
    saveFileChangeRecord: async (record) => {
      touchedPaths.add(record.path)
      record.runId = ownerRunId
      record.partnerId = deps.sideOwnerId ?? payload.partnerId
      await deps.aiFileChangeService.saveRecord(record)
    },
    listFileChangeRecords: async (input) => {
      const records = (await deps.aiFileChangeService.listRecords({ runId: ownerRunId })).items
      return payload.parentToolCallId && input.participatingOnly
        ? records.filter((record) => touchedPaths.has(record.path))
        : records
    },
    isImageGenerationEnabled: deps.isImageGenerationEnabled,
    getToolPreferences: deps.getToolPreferences,
    computerUse: deps.computerUse,
    documentsStore: deps.documentsStore,
    embeddingService: deps.embeddingService,
    assertKbAvailable: async () => {
      if (await deps.hasRunningKnowledgeIndexJob?.()) {
        throw new Error(KB_INDEXING_IN_PROGRESS_ERROR)
      }
      const state = deps.documentsStore.getEmbeddingIndexState(
        deps.embeddingService.getIndexIdentity()
      )
      if (state.staleFileCount + state.staleWebCount > 0) {
        throw new Error(
          '知识库索引与当前向量模型不匹配。请在设置的工作空间中更新索引，或切回原模型后再使用知识库工具。'
        )
      }
      await deps.ensureEmbeddingReady()
    }
  }
}
