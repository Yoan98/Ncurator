import { documentRuntime } from './documentRuntime'
import path from 'node:path'
import { v4 as uuidv4 } from 'uuid'
import { createHumanGraphRunner } from '../../../src/main/services/ai/human/graph/humanGraph'
import { AiFileChangeService } from '../../../src/main/services/ai/fileChanges/AiFileChangeService'
import { DocxApplyService } from '../../../src/main/services/ai/fileChanges/word/DocxApplyService'
import { terminalSessionManager } from '../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import { createAiRunContext } from '../../../src/main/services/ai/runtime'
import type {
  AiApprovalBatchRequest,
  AiApprovalBatchResult
} from '../../../src/main/services/ai/types'
import type { AiRunContext } from '../../../src/main/services/ai/types'
import { ModelService } from '../../../src/main/services/model/ModelService'
import { StorageService } from '../../../src/main/services/storage/StorageService'
import { EmbeddingService } from '../../../src/main/services/vector/EmbeddingService'
import { TransformersEmbeddingExecutor } from '../../../src/main/services/vector/runtime/TransformersEmbeddingExecutor'
import { ensureEmbeddingReady } from '../../../src/main/services/vector/ensureEmbeddingReady'
import { WorkspaceKnowledgePrepareService } from '../../../src/main/services/workspace/WorkspaceKnowledgePrepareService'
import { WorkspaceSourceService } from '../../../src/main/services/workspace/WorkspaceSourceService'
import { getModelsPath } from '../../../src/main/utils/paths'
import type { AiLlmStreamingMode } from '../../../src/shared/types'
import type {
  BackendHarnessMode,
  CreateAiRunContextInput,
  LiveLlmConfig,
  QuestionResolver
} from './test-types'
import type { EventCollector } from '../core/eventCollector'
import { loadLiveLlmConfigFromEnv, TOOL_REAL_LLM_CONFIG_ID } from './llmConfig'
import { createScriptedStructuredOutputDriver } from './scriptedStructuredOutputDriver'

const SCRIPTED_LLM_CONFIG: LiveLlmConfig = {
  id: 'mock-llm-scripted',
  name: 'Mock LLM',
  providerKind: 'openai-compatible',
  base_url: 'https://scripted.local/v1',
  model_name: 'scripted-llm',
  api_key: 'scripted'
}

const resolveRuntimeModelName = (input: {
  mode: BackendHarnessMode
  explicitModelName?: string
  defaultModelName?: string | null
}): string | undefined => {
  const explicitModelName = String(input.explicitModelName || '').trim()
  if (explicitModelName) return explicitModelName

  const defaultModelName = String(input.defaultModelName || '').trim()
  if (defaultModelName) return defaultModelName

  return input.mode === 'mock-llm' ? SCRIPTED_LLM_CONFIG.model_name : undefined
}

const resolveRuntimeConfigId = (mode: BackendHarnessMode): string => {
  if (mode === 'live') return loadLiveLlmConfigFromEnv().id
  if (mode === 'mock-llm') return SCRIPTED_LLM_CONFIG.id
  return mode === 'engine-real' ? 'engine-real-local' : TOOL_REAL_LLM_CONFIG_ID
}

const buildApprovalResolver = (
  policy: CreateAiRunContextInput['approvalPolicy']
): ((request: AiApprovalBatchRequest) => AiApprovalBatchResult) => {
  if (typeof policy === 'function') return policy
  if (policy === 'deny-all') {
    return (request) => ({
      accepted: true,
      decisions: request.items.map((item) => ({
        itemId: item.itemId,
        action: 'reject'
      }))
    })
  }
  if (policy === 'deny-medium-high') {
    return (request) => ({
      accepted: true,
      decisions: request.items.map((item) => ({
        itemId: item.itemId,
        action: 'reject'
      }))
    })
  }
  return (request) => ({
    accepted: true,
    decisions: request.items.map((item) => ({
      itemId: item.itemId,
      action: 'approve'
    }))
  })
}

const buildQuestionResolver = (
  resolver: CreateAiRunContextInput['questionResolver']
): QuestionResolver | undefined => {
  if (resolver) return resolver
  return undefined
}

export type RealAiDepsFactory = {
  storageService: StorageService
  embeddingService: EmbeddingService
  workspaceSourceService: WorkspaceSourceService
  workspaceKnowledgePrepareService: WorkspaceKnowledgePrepareService
  docxApplyService: DocxApplyService
  ensureEmbeddingReady: () => Promise<void>
  prepareEmbeddingModel: () => Promise<void>
  createAiRunContext: (input?: CreateAiRunContextInput) => AiRunContext
  createHumanTaskRunner: (
    input?: CreateAiRunContextInput
  ) => ReturnType<typeof createHumanGraphRunner>
  seedLlmConfig: (config: LiveLlmConfig) => Promise<void>
  close: () => Promise<void>
}

export const createRealAiDepsFactory = async (input: {
  mode: BackendHarnessMode
  runId: string
  runtimeModelName?: string | null
  workspaceRoot: string
  eventCollector: EventCollector
}): Promise<RealAiDepsFactory> => {
  const storageService = new StorageService({
    dbPath: path.join(input.workspaceRoot, '.ncurator-test', 'lancedb')
  })
  await storageService.initialize()

  const embeddingService = new EmbeddingService({
    executor: new TransformersEmbeddingExecutor({
      modelsPath: getModelsPath(),
      modelName: 'jinaai/jina-embeddings-v2-base-zh'
    })
  })
  const modelService = ModelService.getInstance()
  const workspaceSourceService = new WorkspaceSourceService()
  const workspaceKnowledgePrepareService = new WorkspaceKnowledgePrepareService({
    embeddingService,
    documentsStore: storageService.documents
  })

  const aiFileChangeService = new AiFileChangeService(storageService.aiFileChange)
  const docxApplyService = new DocxApplyService(aiFileChangeService)
  const terminalSessionIds = new Set<string>()
  const resolveDocumentCli = documentRuntime(input.workspaceRoot)

  const seedLlmConfig = async (config: LiveLlmConfig): Promise<void> => {
    const { model_name, ...persistedConfig } = config
    void model_name
    await storageService.llm.save(persistedConfig)
  }

  if (input.mode === 'mock-llm') {
    await seedLlmConfig(SCRIPTED_LLM_CONFIG)
  }

  const ensureReady = async (): Promise<void> => {
    await ensureEmbeddingReady({
      embeddingService,
      modelService
    })
  }

  const createContext = (contextInput: CreateAiRunContextInput = {}): AiRunContext => {
    const llmScript = contextInput.llmScript || contextInput.structuredOutputScript
    if (input.mode !== 'mock-llm' && llmScript) {
      throw new Error(`llmScript is only allowed in mock-llm mode; mode=${input.mode}`)
    }

    const bindWorkspace = contextInput.bindWorkspace !== false
    const approvalResolver = buildApprovalResolver(contextInput.approvalPolicy)
    const questionResolver = buildQuestionResolver(contextInput.questionResolver)
    const defaultStreamingMode: AiLlmStreamingMode | undefined = contextInput.streamingModeOverride

    const partnerId = contextInput.partnerId || contextInput.sessionId || 'test-partner'
    terminalSessionIds.add(partnerId)
    void storageService.partner.savePartner({
      id: partnerId,
      name: `backend ${partnerId}`,
      avatar_shape: 'circle',
      avatar_color: 'blue',
      created_at: Date.now(),
      updated_at: Date.now(),
      last_viewed_at: Date.now(),
      pinned: false,
      pinned_at: null
    })
    if (bindWorkspace) {
      void storageService.workspace.saveWorkspace({
        id: 'test-workspace',
        root_path: input.workspaceRoot,
        created_at: Date.now(),
        updated_at: Date.now()
      })
    }
    const runId = contextInput.runId || uuidv4()
    const ctx = createAiRunContext(
      {
        runId,
        ownerRunId: contextInput.ownerRunId,
        partnerId,
        partnerName: `backend ${partnerId}`,
        userMessageId: contextInput.userMessageId || `test-user-message-${runId}`,
        assistantMessageId: `test-assistant-message-${runId}`,
        input: contextInput.userInput || '请处理当前测试任务。',
        executionPermission: contextInput.executionPermission,
        selectedReferences: contextInput.selectedReferences,
        contentNodes: contextInput.contentNodes,
        mainModel: contextInput.mainModel || {
          configId: resolveRuntimeConfigId(input.mode),
          modelName:
            resolveRuntimeModelName({
              mode: input.mode,
              explicitModelName: contextInput.modelName,
              defaultModelName: input.runtimeModelName
            }) || ''
        },
        workspaceRoots: bindWorkspace ? [input.workspaceRoot] : []
      },
      {
        defaultStreamingMode,
        isImageGenerationEnabled: async () => (await storageService.appSettings.get()).imageGenerationEnabled,
        llmStore: storageService.llm,
        partnerStore: storageService.partner,
        chatMessageLogStore: storageService.chatMessageLog,
        subagentStore: storageService.subagent,
        documentsStore: storageService.documents,
        embeddingService,
        ensureEmbeddingReady: ensureReady,
        hasRunningKnowledgeIndexJob: async () =>
          await storageService.workspaceIndexJob.hasRunningPrepareJob(),
        docxApplyService,
        saveFileChangeRecord: async (record) => {
          await aiFileChangeService.saveRecord(record)
        },
        listFileChangeRecords: async (request) =>
          (await aiFileChangeService.listRecords(request)).items,
        isCancelled: contextInput.checkCancelledOverride || (() => false),
        hasPendingUserMessages: contextInput.hasPendingUserMessages,
        waitForPendingUserMessageSubmissions: contextInput.waitForPendingUserMessageSubmissions,
        sendEvent: (event) => {
          input.eventCollector.add(event)
          contextInput.observeEvent?.(event)
        },
        recordLlmIo: (record) => input.eventCollector.addLlmIo(record),
        requestApprovalBatch: async (request) => {
          input.eventCollector.add({
            type: 'approval_batch_required',
            runId,
            taskId: request.taskId,
            batchId: request.batchId,
            items: request.items,
            createdAt: Date.now(),
            stage: request.stage,
            internal: request.internal
          })
          const decision = approvalResolver(request)
          input.eventCollector.add({
            type: 'approval_batch_decision',
            runId,
            taskId: request.taskId,
            batchId: request.batchId,
            decisions: decision.accepted
              ? decision.decisions
              : request.items.map((item) => ({
                  itemId: item.itemId,
                  action: 'reject' as const,
                  message: decision.error
                })),
            decidedAt: Date.now(),
            stage: request.stage,
            internal: request.internal
          })
          return decision
        },
        requestUserQuestion: async (request) => {
          input.eventCollector.add({
            type: 'human_interaction_required',
            runId,
            taskId: request.taskId,
            interactionId: request.interactionId,
            interaction: {
              kind: 'question',
              interactionId: request.interactionId,
              toolCallId: request.toolCallId,
              questions: request.questions
            },
            createdAt: Date.now(),
            stage: request.stage
          })
          const result = await questionResolver?.(request)
          if (result?.accepted && result.result) {
            input.eventCollector.add({
              type: 'human_interaction_resolved',
              runId,
              taskId: request.taskId,
              interactionId: request.interactionId,
              kind: 'question',
              result: { answers: result.result.answers },
              resolvedAt: Date.now(),
              stage: request.stage
            })
          }
          return { accepted: true }
        },
        llmDriver: llmScript ? createScriptedStructuredOutputDriver(llmScript) : undefined,
        chatToolsWrapper: contextInput.chatToolsWrapper,
        browserUseService: contextInput.browserUseService,
        webCrawlerService: contextInput.webCrawlerService,
        userSkillService: contextInput.userSkillService,
        scheduledTaskService: contextInput.scheduledTaskService
      }
    )

    if (!process.versions.electron) ctx.resolveDocumentCli = resolveDocumentCli
    return contextInput.humanRuntimeOverrides
      ? {
          ...ctx,
          humanRuntimeOverrides: contextInput.humanRuntimeOverrides
        }
      : ctx
  }

  return {
    storageService,
    embeddingService,
    workspaceSourceService,
    workspaceKnowledgePrepareService,
    docxApplyService,
    ensureEmbeddingReady: ensureReady,
    prepareEmbeddingModel: async () => {
      const modelName = embeddingService.getModelName()
      if (!modelService.isModelDownloaded(modelName)) {
        await modelService.downloadModel(modelName)
      }
      await ensureReady()
    },
    createAiRunContext: createContext,
    createHumanTaskRunner: (contextInput = {}) => {
      const ctx = createContext(contextInput)
      const run = createHumanGraphRunner({ ctx })
      return async (taskInput, options) => {
        return await run(taskInput, options)
      }
    },
    seedLlmConfig,
    close: async () => {
      await Promise.all(
        Array.from(terminalSessionIds, (sessionId) =>
          terminalSessionManager.closeByChatSession(sessionId)
        )
      )
      await storageService.close()
    }
  }
}
