import type { AiRunEvent, AiLlmIoRecord, ChatMessageContentNode } from '../../../src/shared/types'
import { ChatRunService } from '../../../src/main/services/ai/ChatRunService'
import { AiRunResourceManager } from '../../../src/main/services/ai/run/AiRunResourceManager'
import { AiRunService } from '../../../src/main/services/ai/AiRunService'
import { createScriptedStructuredOutputDriver } from './scriptedStructuredOutputDriver'
import type { BackendTestRuntime, CreateAiRunContextInput } from './test-types'
import { ensureEmbeddingReady } from '../../../src/main/services/vector/ensureEmbeddingReady'
import type { AiRunStartPayload, AiRunDeps } from '../../../src/main/services/ai/types'

/** Uses the same top-level runtime as ChatRunService, including subagent dispatch and cleanup. */
export const createAiServiceTestRunner = async (
  runtime: BackendTestRuntime,
  options: CreateAiRunContextInput & {
    abortSignal?: AbortSignal
    computerUse?: AiRunDeps['computerUse']
  } = {}
) => {
  const executionRunId = options.runId || runtime.runId
  const context = runtime.createAiRunContext({ ...options, runId: executionRunId })
  const config = await context.getLlmConfig()
  const payload: AiRunStartPayload = {
    runId: executionRunId,
    ownerRunId: options.ownerRunId,
    partnerId: context.partnerId,
    partnerName: context.partnerName,
    userMessageId: `user-${executionRunId}`,
    assistantMessageId: `assistant-${executionRunId}`,
    input: options.userInput || '完成当前任务',
    workspaceRoots: context.workspaceRoots,
    mainModel: { configId: config.id, modelName: config.model_name || '', effort: config.effort },
    preference: context.preference,
    executionPermission: options.executionPermission || 'full_access',
    selectedReferences: options.selectedReferences,
    contentNodes: options.contentNodes
  }
  const events: AiRunEvent[] = []
  const io: AiLlmIoRecord[] = []
  const deps: AiRunDeps = {
    defaultStreamingMode: options.streamingModeOverride,
    isImageGenerationEnabled: async () => (await runtime.storageService.appSettings.get()).imageGenerationEnabled,
    getToolPreferences: () => runtime.storageService.appSettings.getToolPreferences(),
    llmStore: runtime.llmStore,
    userSkillService: options.userSkillService,
    partnerStore: runtime.partnerStore,
    chatMessageLogStore: runtime.storageService.chatMessageLog,
    subagentStore: runtime.storageService.subagent,
    documentsStore: runtime.documentsStore,
    embeddingService: runtime.embeddingService,
    ensureEmbeddingReady: () =>
      ensureEmbeddingReady({ embeddingService: runtime.embeddingService }),
    resolveDocumentCli: context.resolveDocumentCli,
    renderWordPreview: context.renderWordPreview,
    aiFileChangeService: runtime.aiFileChangeService,
    abortSignal: options.abortSignal,
    isCancelled: () => options.abortSignal?.aborted === true,
    hasPendingUserMessages: options.hasPendingUserMessages,
    waitForPendingUserMessageSubmissions: options.waitForPendingUserMessageSubmissions,
    sendEvent: (event) => {
      events.push(event)
      runtime.eventCollector.add(event)
      options.observeEvent?.(event)
    },
    recordLlmIo: (record) => {
      io.push(record)
      runtime.eventCollector.addLlmIo(record)
    },
    requestApprovalBatch: context.requestApprovalBatch,
    computerUse: options.computerUse,
    requestUserQuestion: context.requestUserQuestion,
    llmDriver: options.llmScript
      ? createScriptedStructuredOutputDriver(options.llmScript)
      : undefined,
    humanRuntimeOverrides: options.humanRuntimeOverrides,
    browserUseService: options.browserUseService,
    webCrawlerService: options.webCrawlerService
  }
  return { payload, deps, events, io, run: () => AiRunService.getInstance().run(payload, deps) }
}

/** Production submission and approval routing; only the model driver can be scripted. */
export const createChatServiceTestRunner = async (
  runtime: BackendTestRuntime,
  options: CreateAiRunContextInput = {}
) => {
  const context = runtime.createAiRunContext(options)
  const config = await context.getLlmConfig()
  const events: AiRunEvent[] = []
  const io: AiLlmIoRecord[] = []
  const service = new ChatRunService({
    userSkillService: options.userSkillService,
    partnerStore: runtime.partnerStore,
    chatMessageLogStore: runtime.storageService.chatMessageLog,
    subagentStore: runtime.storageService.subagent,
    aiRunStore: runtime.storageService.aiRun,
    documentsStore: runtime.documentsStore,
    embeddingService: runtime.embeddingService,
    isImageGenerationEnabled: async () => (await runtime.storageService.appSettings.get()).imageGenerationEnabled,
    getToolPreferences: () => runtime.storageService.appSettings.getToolPreferences(),
    llmStore: runtime.llmStore,
    workspaceStore: runtime.storageService.workspace,
    workspaceIndexJobStore: runtime.storageService.workspaceIndexJob,
    webSourceStore: runtime.storageService.webSource,
    ensureEmbeddingReady: () =>
      ensureEmbeddingReady({ embeddingService: runtime.embeddingService }),
    resolveDocumentCli: context.resolveDocumentCli,
    renderWordPreview: context.renderWordPreview,
    aiFileChangeService: runtime.aiFileChangeService,
    runResourceManager: new AiRunResourceManager(),
    llmDriver: options.llmScript
      ? createScriptedStructuredOutputDriver(options.llmScript)
      : undefined,
    resolveHumanRuntimeOverrides: () => options.humanRuntimeOverrides,
    broadcastEvent: (event) => {
      events.push(event)
      runtime.eventCollector.add(event)
      options.observeEvent?.(event)
    },
    recordLlmIo: (record) => {
      io.push(record)
      runtime.eventCollector.addLlmIo(record)
    }
  })
  const submit = async (userInput?: string, selections: ChatMessageContentNode[] = []) => {
    const response = await service.submit({
      partnerId: context.partnerId,
      contentNodes: (!userInput && options.contentNodes) || [
        { kind: 'text', text: userInput || options.userInput || '完成当前任务' },
        ...selections
      ],
      executionPermission: options.executionPermission || 'review',
      mainModel: { configId: config.id, modelName: config.model_name || '', effort: config.effort }
    })
    if (!response.success || !response.run) throw new Error(response.error || 'submission failed')
    const runId = response.run.id
    // Read the production execution promise so the fixture cannot close storage during cleanup.
    const execution = (
      service as object as { executions: Map<string, Promise<void>> }
    ).executions.get(runId)
    return {
      runId,
      wait: async () => {
        await execution
        return runtime.storageService.aiRun.getRun(runId)
      }
    }
  }
  return { service, submit, events, io, files: runtime.aiFileChangeService, partnerId: context.partnerId }
}
