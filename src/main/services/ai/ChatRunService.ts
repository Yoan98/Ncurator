import type { AiSubagentStore } from '../storage/domains/AiSubagentStore'
import { resolveUserContent } from '../sourceScope/userContent'
import { buildReferenceScope } from './human/prompts/referenceScope'
import { appendFileChangeArtifactsAndEmitEvents } from './utils/artifacts'
import { BrowserWindow } from 'electron'
import { v4 as uuidv4, v5 as uuidv5 } from 'uuid'
import { AiRunService } from './AiRunService'
import { selectContextUsageSample, type ContextUsageSample } from './contextUsage'
import { classifyThrownErrorToAiRunFailure } from './utils/runFailure'
import { resolveAiRunFailurePresentation } from './runFailureCatalog'
import { terminalSessionManager } from './human/tools/terminal/TerminalSessionManager'
import type { AiRunResourceManager } from './run/AiRunResourceManager'
import { normalizeSelectedReferences } from './utils/runContext'
import { validateSelectedReferencesForRun } from '../sourceScope/validation'
import { deletePartnerRootDir } from '../assets/WorkspaceAssetService'
import type { AiFileChangeService } from './fileChanges/AiFileChangeService'
import type { PartnerCacheService } from '../assets/PartnerCacheService'
import type { DocxApplyService } from './human/tools/docx/review/DocxApplyService'
import type { DocumentsStore } from '../storage/domains/DocumentsStore'
import type { PartnerStore } from '../storage/domains/PartnerStore'
import type { AiRunStore } from '../storage/domains/AiRunStore'
import type { LlmConfigStore } from '../storage/domains/LlmConfigStore'
import type { WorkspaceStore } from '../storage/domains/WorkspaceStore'
import type { WorkspaceIndexJobStore } from '../storage/domains/WorkspaceIndexJobStore'
import type { WebSourceStore } from '../storage/domains/WebSourceStore'
import type { EmbeddingService } from '../vector/EmbeddingService'
import type { BrowserEmbedService } from '../browser/BrowserEmbedService'
import type { WebCrawlerService } from '../webCrawler/types'
import type { RunModelTelemetry, TelemetryService, TelemetryFailureCode } from '../telemetry/TelemetryService'
import type { AppErrorLogService } from '../logging/AppErrorLogService'
import type { AiRunDeps, AiApprovalBatchRequest, AiApprovalBatchResult } from './types'
import { PRODUCT_NAME_ZH } from '../../../shared/constants'
import type { ChatMessageLogStore } from '../storage/domains/ChatMessageLogStore'
import type {
  AiArtifactRef,
  AiExecutionPermission,
  AiLlmIoRecord,
  AiPreference,
  AiRunApprovalBatchDecisionRequest,
  AiRunApprovalBatchDecisionResponse,
  AiRunCancelResponse,
  AiRunEvent,
  AiRunRecord,
  ChatMessage,
  ChatMessageContentNode,
  PartnerClearContextResponse,
  PartnerOpenRequest,
  PartnerOpenResponse,
  PartnerRunSummariesResponse,
  PartnerSnapshotResponse,
  ChatTurnRetractLatestRequest,
  ChatTurnRetractLatestResponse,
  ChatSubmitRequest,
  ChatSubmitResponse,
  AskUserQuestionResult,
  AiRunHumanInteractionRequest,
  AiRunHumanInteractionResponse,
  PendingHumanInteraction,
  PendingChatMessage,
  UserQuestion,
  JsonObject
} from '../../../shared/types'
import { projectAiConversationMessages } from '../../../shared/workbench/conversationProjection'
import { buildBrainUserMessageForInput } from './human/prompts/brain'
import { currentDomesticDesktopAccount } from '../officialApi/desktopAccount'
import { isManagedModelConfigId, resolveManagedRuntimeConfig } from '../officialApi/managedModel'

type ManagedRunBinding = {
  session: AbortSignal
  modelConfig: ReturnType<typeof resolveManagedRuntimeConfig>
}

type ActiveApproval = {
  event: Extract<AiRunEvent, { type: 'approval_batch_required' }>
  abortSignal?: AbortSignal
  settle: (result: AiApprovalBatchResult) => void
}

type ActiveQuestion = {
  interactionId: string
  taskId: string
  toolCallId: string
  questions: UserQuestion[]
  resolve: (
    result: { accepted: true; result: AskUserQuestionResult } | { accepted: false; error: string }
  ) => void
}

type ActiveRun = {
  fileChangeOwnerRunId?: string
  run: AiRunRecord
  managed?: ManagedRunBinding
  managedMessages: Map<string, ManagedRunBinding>
  telemetryModel?: RunModelTelemetry
  contentNodes?: ChatMessageContentNode[]
  cancelled: boolean
  finalizing: boolean
  deleted: boolean
  abortController: AbortController
  eventQueue: Promise<void>
  projectionFlushTimer: ReturnType<typeof setTimeout> | null
  pendingUserMessageSubmissions: Set<Promise<void>>
}

type ChatRunServiceDeps = {
  partnerStore: PartnerStore
  partnerCacheService?: PartnerCacheService
  subagentStore: AiSubagentStore
  chatMessageLogStore: ChatMessageLogStore
  aiRunStore: AiRunStore
  documentsStore: DocumentsStore
  embeddingService: EmbeddingService
  llmStore: LlmConfigStore
  workspaceStore: WorkspaceStore
  workspaceIndexJobStore: WorkspaceIndexJobStore
  webSourceStore: WebSourceStore
  ensureEmbeddingReady: () => Promise<void>
  docxApplyService: DocxApplyService
  aiFileChangeService: AiFileChangeService
  runResourceManager: AiRunResourceManager
  browserUseService?: BrowserEmbedService
  webCrawlerService?: WebCrawlerService
  partnerMemory?: AiRunDeps['partnerMemory']
  userSkillService?: AiRunDeps['userSkillService']
  scheduledTaskService?:
    | import('../scheduler/ScheduledTaskService').ScheduledTaskService
    | (() => import('../scheduler/ScheduledTaskService').ScheduledTaskService | undefined)
  telemetryService?: TelemetryService
  errorLogService?: AppErrorLogService
  llmDriver?: AiRunDeps['llmDriver']
  recordLlmIo?: (record: AiLlmIoRecord) => void
  broadcastEvent?: (event: AiRunEvent) => void
  autoStartRuns?: boolean
  resolveHumanRuntimeOverrides?: (
    run: AiRunRecord
  ) => AiRunDeps['humanRuntimeOverrides'] | Promise<AiRunDeps['humanRuntimeOverrides']>
  bindManagedModel?: typeof bindManagedModel
  onRunTerminal?: (
    run: AiRunRecord,
    status: Extract<AiRunRecord['status'], 'completed' | 'failed' | 'cancelled'>
  ) => void | Promise<void>
  onQuestionRequired?: (run: AiRunRecord, interactionId: string) => void | Promise<void>
}

const ACTIVE_RUN_STATUSES: AiRunRecord['status'][] = [
  'running',
  'waiting_human',
  'waiting_approval'
]
const isActiveRunRecord = (run: AiRunRecord): boolean =>
  ACTIVE_RUN_STATUSES.includes(run.status) ||
  (run.status === 'continued' && (run.pendingMessages?.length || 0) > 0)
const INTERRUPTED_RUN_MESSAGE = '运行已中断，请重新发送消息。'
const PARTIAL_SAVE_DELAY_MS = 500

function bindManagedModel(selection: NonNullable<ChatSubmitRequest['mainModel']>): ManagedRunBinding {
  const scope = currentDomesticDesktopAccount().managedCallScope()
  return {
    session: scope.session,
    modelConfig: resolveManagedRuntimeConfig(selection.configId, selection.modelName, scope, selection.effort)
  }
}

const stoppedManagedSubmission = { success: false, error: '请重新登录馆长后再发送' } as const

const normalizeAiPreference = (value: unknown): AiPreference =>
  value === 'local_sources_relaxed' || value === 'local_sources_strict' ? value : 'default'

const normalizeExecutionPermission = (
  value: AiExecutionPermission | undefined
): AiExecutionPermission => (value === 'full_access' ? 'full_access' : 'review')

const appendArtifact = (artifacts: AiArtifactRef[] | undefined, artifact: AiArtifactRef) => {
  const current = artifacts || []
  const key = `${artifact.kind}:${artifact.path}:${artifact.applyId || ''}`
  if (current.some((item) => `${item.kind}:${item.path}:${item.applyId || ''}` === key)) {
    return current
  }
  return [...current, artifact]
}

export class ChatRunService {
  private stopping = false
  private readonly activeRuns = new Map<string, ActiveRun>()
  private readonly executions = new Map<string, Promise<void>>()
  private readonly activeApprovals = new Map<string, ActiveApproval[]>()
  private readonly activeQuestions = new Map<string, ActiveQuestion>()
  private readonly pendingPartnerSubmissions = new Set<string>()
  private readonly pendingManagedSubmissions = new Set<ManagedRunBinding>()
  private readonly contextUsageSamples = new Map<string, ContextUsageSample>()

  public constructor(private readonly deps: ChatRunServiceDeps) {}

  public beginShutdown(): void {
    this.stopping = true
    // Preserve the interrupted state for failInterruptedRuns on the next launch.
    for (const [runId, entry] of this.activeRuns) {
      entry.abortController.abort()
      this.activeQuestions.get(runId)?.resolve({ accepted: false, error: '应用正在退出' })
    }
  }

  public async flushInterruptedRuns(): Promise<void> {
    await Promise.all(Array.from(this.activeRuns.values(), (entry) => this.flushInterruptedRun(entry)))
  }

  private async flushInterruptedRun(entry: ActiveRun): Promise<void> {
    const runId = entry.run.id
    await this.flushRunEvents(runId)
    if (!entry.projectionFlushTimer) return
    this.clearProjectionFlush(runId)
    await this.deps.aiRunStore.saveRun(entry.run)
  }

  public getContextUsageSample(partnerId: string): ContextUsageSample | undefined {
    const normalizedPartnerId = String(partnerId || '').trim()
    return normalizedPartnerId ? this.contextUsageSamples.get(normalizedPartnerId) : undefined
  }

  private async loadProjectedPartnerMessages(partnerId: string): Promise<ChatMessage[]> {
    const [records, runs] = await Promise.all([
      this.deps.chatMessageLogStore.list(partnerId),
      this.deps.aiRunStore.listRunsByPartner(partnerId)
    ])
    return projectAiConversationMessages({ partnerId, records, runs })
  }

  /**
   * 一页消息 = 最近若干轮（run）。只读这一轮的记录再投影，历史再长也不影响单页成本；
   * 日期轴单独用 SQL 统计，同样不吃全量投影。
   */
  private async getProjectedMessagesPage(input: {
    partnerId: string
    limit: number
    beforeTimestamp?: number
  }): Promise<{ messages: ChatMessage[]; hasMoreBefore: boolean; dayStarts: number[] }> {
    const safeLimit = Math.max(1, Math.min(100, Number(input.limit || 30)))
    const [runPage, dayStarts] = await Promise.all([
      this.deps.aiRunStore.listRunsPage({
        partnerId: input.partnerId,
        limit: safeLimit,
        beforeCreatedAt: Number(input.beforeTimestamp)
      }),
      this.deps.chatMessageLogStore.listDayStarts(input.partnerId)
    ])
    const records = await this.deps.chatMessageLogStore.listByPartnerRunIds(
      input.partnerId,
      runPage.runs.map((run) => run.id)
    )
    const messages = projectAiConversationMessages({
      partnerId: input.partnerId,
      records,
      runs: runPage.runs
    }).sort((left, right) => left.timestamp - right.timestamp)
    return { messages, hasMoreBefore: runPage.hasMoreBefore, dayStarts }
  }

  public async listPartnerMessages(partnerId: string): Promise<ChatMessage[]> {
    return await this.loadProjectedPartnerMessages(partnerId)
  }

  public hasActivePartnerRun(partnerId: string): boolean {
    const id = String(partnerId || '').trim()
    if (!id) return false
    return (
      this.pendingPartnerSubmissions.has(id) ||
      Array.from(this.activeRuns.values()).some((entry) => entry.run.partnerId === id)
    )
  }

  public async failInterruptedRuns(): Promise<void> {
    this.deps.subagentStore.interruptActive()
    const interrupted = await this.deps.aiRunStore.listRunsByStatuses([
      ...ACTIVE_RUN_STATUSES,
      'continued'
    ])
    const partners = await this.deps.partnerStore.listPartners()
    for (const partnerId of new Set([
      ...partners.map((partner) => partner.id),
      ...interrupted.map((run) => run.partnerId)
    ])) {
      const reviews = await this.deps.aiFileChangeService.sessions
        .recoverPartner(partnerId)
        .catch((error) => {
          console.error('[FILE-REVIEW-RECOVERY]', { partnerId, error })
          return []
        })
      for (const ownerId of new Set(reviews.map((record) => record.runId))) {
        const owner = await this.deps.aiRunStore.getRun(ownerId)
        if (!owner) continue
        owner.artifacts = appendFileChangeArtifactsAndEmitEvents({
          existingArtifacts: owner.artifacts,
          records: reviews.filter((record) => record.runId === ownerId),
          runId: ownerId,
          taskId: ownerId,
          sendEvent: () => undefined
        })
        await this.deps.aiRunStore.saveRun(owner)
      }
    }
    const removedContinuations = new Set<string>()
    for (const interruptedRun of interrupted) {
      if (removedContinuations.has(interruptedRun.id)) continue
      const run = await this.deps.aiRunStore.getRun(interruptedRun.id)
      if (!run) continue
      if (run.status === 'continued' && (run.pendingMessages?.length || 0) === 0) continue
      const pending = run.pendingMessages || []
      const latestQueued = pending[pending.length - 1]
      if (latestQueued) {
        const orphanedContinuationId = `queued-${latestQueued.id}`
        const orphanedContinuation = await this.deps.aiRunStore.getRun(orphanedContinuationId)
        if (orphanedContinuation?.status === 'running') {
          await this.deps.aiRunStore.deleteRunsByIds([orphanedContinuationId])
          removedContinuations.add(orphanedContinuationId)
        }
      }
      await this.parkQueuedMessages(run, true)
      const now = Date.now()
      const nextRun: AiRunRecord = {
        ...run,
        status: 'failed',
        failureCode: 'process_interrupted',
        error: INTERRUPTED_RUN_MESSAGE,
        partialAnswer: run.partialAnswer || INTERRUPTED_RUN_MESSAGE,
        finalAnswer: run.finalAnswer || INTERRUPTED_RUN_MESSAGE,
        pendingApproval: undefined,
        pendingInteraction: undefined,
        updatedAt: now,
        finishedAt: now
      }
      await this.deps.aiRunStore.saveRun(nextRun)
      try {
        this.trackRunResult(nextRun)
        await this.deps.onRunTerminal?.(nextRun, 'failed')
      } catch (error) {
        console.error('[CHAT-RUN] terminal notification failed:', error)
      }
    }
  }

  public async getPartnerSnapshot(partnerId: string): Promise<PartnerSnapshotResponse> {
    const normalizedPartnerId = String(partnerId || '').trim()
    if (!normalizedPartnerId) return { messages: [], runs: [], activeRuns: [] }
    const messages = await this.loadProjectedPartnerMessages(normalizedPartnerId)
    const runs = await this.deps.aiRunStore.listRunsByPartner(normalizedPartnerId)
    const runSnapshots = await Promise.all(runs.map((run) => this.buildRunSnapshot(run)))
    const activeRuns = runSnapshots.filter((snapshot) => isActiveRunRecord(snapshot.run))
    return { messages, runs: runSnapshots, activeRuns }
  }

  public async openPartner(input: PartnerOpenRequest): Promise<PartnerOpenResponse> {
    const startedAt = Date.now()
    const normalizedPartnerId = String(input.partnerId || '').trim()
    if (!normalizedPartnerId)
      return { messages: [], hasMoreBefore: false, activeRuns: [], messageDayStarts: [] }
    const [partner, page, activeRunRecords] = await Promise.all([
      this.deps.partnerStore.getPartner(normalizedPartnerId),
      this.getProjectedMessagesPage({
        partnerId: normalizedPartnerId,
        limit: input.limit || 30,
        beforeTimestamp: input.beforeTimestamp
      }),
      this.deps.aiRunStore.listRunsByPartner(normalizedPartnerId, [
        ...ACTIVE_RUN_STATUSES,
        'continued'
      ])
    ])
    const activeRuns = await Promise.all(
      activeRunRecords.filter(isActiveRunRecord).map((run) => this.buildRunSnapshot(run))
    )
    const response: PartnerOpenResponse = {
      partner: partner || undefined,
      messages: page.messages,
      hasMoreBefore: page.hasMoreBefore,
      activeRuns,
      messageDayStarts: page.dayStarts
    }
    this.logSlowChatQuery('partner-open', startedAt, {
      partnerId: normalizedPartnerId,
      messages: response.messages.length,
      activeRuns: response.activeRuns.length
    })
    return response
  }

  public async getPartnerRunSummaries(partnerId: string): Promise<PartnerRunSummariesResponse> {
    const startedAt = Date.now()
    const normalizedPartnerId = String(partnerId || '').trim()
    if (!normalizedPartnerId) return { runs: [] }
    const runs = await this.deps.aiRunStore.listRunsByPartner(normalizedPartnerId)
    const recentRuns = [...runs]
      .sort((left, right) => right.createdAt - left.createdAt)
      .slice(0, 50)
    const response = {
      runs: await Promise.all(recentRuns.map((run) => this.buildRunSnapshot(run)))
    }
    this.logSlowChatQuery('partner-run-summaries', startedAt, {
      partnerId: normalizedPartnerId,
      runs: response.runs.length
    })
    return response
  }

  public async retractLatestTurn(
    payload: ChatTurnRetractLatestRequest
  ): Promise<ChatTurnRetractLatestResponse> {
    const partnerId = String(payload?.partnerId || '').trim()
    const userMessageId = String(payload?.userMessageId || '').trim()
    if (!partnerId || !userMessageId) {
      return { success: false, messages: [], error: 'partnerId and userMessageId are required' }
    }
    const activeRuns = Array.from(this.activeRuns.values()).filter(
      (entry) => entry.run.partnerId === partnerId && isActiveRunRecord(entry.run)
    )
    if (activeRuns.length > 0) {
      return { success: false, messages: [], error: '当前伙伴仍在运行，不能编辑消息' }
    }

    const runs = await this.deps.aiRunStore.listRunsByPartner(partnerId)
    const latestRun = [...runs].sort((left, right) => right.createdAt - left.createdAt)[0]
    if (!latestRun || latestRun.userMessageId !== userMessageId) {
      const messages = await this.loadProjectedPartnerMessages(partnerId)
      return { success: false, messages, error: '只能编辑最新一条用户消息' }
    }

    const messages = await this.loadProjectedPartnerMessages(partnerId)
    const target = messages.find((message) => message.id === userMessageId)
    if (!target || target.role !== 'user') {
      return { success: false, messages, error: '只能撤回用户消息' }
    }

    const run = latestRun
    const assistantMessage = messages.find((message) => message.id === run.assistantMessageId)

    await this.deps.aiRunStore.deleteRunsByIds([run.id])
    this.contextUsageSamples.delete(partnerId)
    const nextMessages = await this.loadProjectedPartnerMessages(partnerId)

    return {
      success: true,
      userMessage: target,
      assistantMessageId: assistantMessage?.id,
      runId: run.id,
      messages: nextMessages
    }
  }

  public async deletePartner(partnerId: string): Promise<void> {
    const normalizedPartnerId = String(partnerId || '').trim()
    if (!normalizedPartnerId) return
    if (this.deps.partnerCacheService?.isCleaning(normalizedPartnerId))
      throw new Error('当前伙伴正在清理数据，请稍后再试')

    const affectedRuns = Array.from(this.activeRuns.entries()).filter(
      ([, entry]) => entry.run.partnerId === normalizedPartnerId
    )
    for (const [runId, entry] of affectedRuns) {
      entry.cancelled = true
      entry.deleted = true
      entry.abortController.abort()
      this.clearProjectionFlush(runId)
      const approval = this.activeApprovals.get(runId)
      approval?.forEach((pending) => pending.settle({ accepted: false, error: '当前伙伴已删除' }))
      this.activeApprovals.delete(runId)
      this.activeQuestions.get(runId)?.resolve({ accepted: false, error: '当前伙伴已删除' })
      this.activeQuestions.delete(runId)
    }

    await Promise.allSettled(affectedRuns.map(([runId]) => this.executions.get(runId)))
    await Promise.all(affectedRuns.map(([, entry]) => entry.eventQueue.catch(() => {})))
    await terminalSessionManager.closeByChatSession(normalizedPartnerId)
    await this.deps.partnerStore.deletePartner(normalizedPartnerId)
    this.contextUsageSamples.delete(normalizedPartnerId)
    await this.deps.aiRunStore.deleteRunsByPartner(normalizedPartnerId)
    await deletePartnerRootDir(normalizedPartnerId)
  }

  public async clearPartnerContext(
    partnerId: string,
    deleteFileChanges = false
  ): Promise<PartnerClearContextResponse> {
    const normalizedPartnerId = String(partnerId || '').trim()
    if (!normalizedPartnerId) return { success: false, error: 'partnerId is required' }
    const partner = await this.deps.partnerStore.getPartner(normalizedPartnerId)
    if (!partner) return { success: false, error: 'partner not found' }
    if (
      this.pendingPartnerSubmissions.has(normalizedPartnerId) ||
      Array.from(this.activeRuns.values()).some(
        (entry) => entry.run.partnerId === normalizedPartnerId && isActiveRunRecord(entry.run)
      )
    ) {
      return { success: false, error: '当前伙伴仍在运行，不能清空消息记录' }
    }
    const clear = async (): Promise<PartnerClearContextResponse> => {
      await this.deps.partnerCacheService?.clearPartnerFiles(normalizedPartnerId, deleteFileChanges)
      this.contextUsageSamples.delete(normalizedPartnerId)
      this.deps.subagentStore.deleteByPartner(normalizedPartnerId)
      await this.deps.chatMessageLogStore.deleteByPartner(normalizedPartnerId)
      await this.deps.aiRunStore.deleteRunsByPartner(normalizedPartnerId)
      return { success: true, clearedAt: Date.now() }
    }
    return this.deps.partnerCacheService
      ? await this.deps.partnerCacheService.withIdlePartner(normalizedPartnerId, clear)
      : await clear()
  }

  public async submit(payload: ChatSubmitRequest): Promise<ChatSubmitResponse> {
    if (this.stopping) return { success: false, error: '应用正在退出' }
    const partnerId = String(payload?.partnerId || '').trim()
    if (!Array.isArray(payload?.contentNodes) || payload.contentNodes.length === 0)
      return { success: false, error: '请输入你的想法后再发送' }
    if (!partnerId) return { success: false, error: 'partnerId is required' }
    if (this.deps.partnerCacheService?.isCleaning(partnerId))
      return { success: false, error: '当前伙伴正在清理数据，请稍后再发送' }
    if (this.pendingPartnerSubmissions.has(partnerId)) {
      return { success: false, error: '当前伙伴已有运行中的任务，请等待完成后再发送。' }
    }
    let managed: ManagedRunBinding | undefined
    if (payload.mainModel && isManagedModelConfigId(payload.mainModel.configId)) {
      try { managed = (this.deps.bindManagedModel ?? bindManagedModel)(payload.mainModel) }
      catch { return stoppedManagedSubmission }
      this.pendingManagedSubmissions.add(managed)
    }
    this.pendingPartnerSubmissions.add(partnerId)
    try {
      const activeRun = Array.from(this.activeRuns.values()).find(
        (entry) => entry.run.partnerId === partnerId && isActiveRunRecord(entry.run)
      )
      let response: ChatSubmitResponse
      if (activeRun) {
        const finishSubmission = this.registerPendingUserMessageSubmission(activeRun)
        try {
          response = await this.enqueueMessage(
            activeRun,
            await resolveUserContent(
              { ...payload, partnerId },
              {
                documents: this.deps.documentsStore,
                workspace: this.deps.workspaceStore,
                webSources: this.deps.webSourceStore
              }
            ),
            managed
          )
        } finally {
          finishSubmission()
        }
      } else {
        response = await this.submitAi(
          await resolveUserContent(
            { ...payload, partnerId },
            {
              documents: this.deps.documentsStore,
              workspace: this.deps.workspaceStore,
              webSources: this.deps.webSourceStore
            }
          ),
          managed
        )
      }
      this.trackSubmitResult(response)
      return response
    } finally {
      this.pendingPartnerSubmissions.delete(partnerId)
      if (managed) this.pendingManagedSubmissions.delete(managed)
    }
  }

  private registerPendingUserMessageSubmission(activeRun: ActiveRun): () => void {
    let resolveSubmission: () => void = () => {}
    const submission = new Promise<void>((resolve) => {
      resolveSubmission = resolve
    })
    activeRun.pendingUserMessageSubmissions.add(submission)
    let released = false
    return () => {
      if (released) return
      released = true
      activeRun.pendingUserMessageSubmissions.delete(submission)
      resolveSubmission()
    }
  }

  private async waitForPendingUserMessageSubmissions(runId: string): Promise<void> {
    while (true) {
      const activeRun = this.activeRuns.get(runId)
      if (!activeRun || activeRun.pendingUserMessageSubmissions.size === 0) return
      await Promise.all([...activeRun.pendingUserMessageSubmissions])
    }
  }

  private hasPendingContinuation(entry: ActiveRun): boolean {
    return entry.run.pendingMessages?.some(message => !entry.managedMessages.get(message.id)?.session.aborted) === true
  }

  private async prepareFileChangeFinalization(
    runId: string,
    allowContinuation: boolean
  ): Promise<boolean> {
    const entry = this.activeRuns.get(runId)
    if (!entry) return true
    // Seal before awaiting registered submissions, so no new message can race review generation.
    entry.finalizing = true
    await this.waitForPendingUserMessageSubmissions(runId)
    if (allowContinuation && this.hasPendingContinuation(entry)) {
      entry.finalizing = false
      return false
    }
    return true
  }

  private async enqueueMessage(
    activeRun: ActiveRun,
    payload: Awaited<ReturnType<typeof resolveUserContent>>,
    managed?: ManagedRunBinding
  ): Promise<ChatSubmitResponse> {
    const { run } = activeRun
    if (activeRun.finalizing)
      return { success: false, error: '当前运行正在结束，请等待完成后再发送。' }
    if (
      activeRun.cancelled ||
      (run.status !== 'running' &&
        !(run.status === 'continued' && (run.pendingMessages?.length || 0) > 0)) ||
      this.activeApprovals.has(run.id) ||
      this.activeQuestions.has(run.id)
    ) {
      return { success: false, error: '当前正在等待审批或回答，暂时不能追加消息。' }
    }
    if (!(await this.deps.partnerStore.getPartner(payload.partnerId))) {
      return { success: false, error: 'partner not found' }
    }
    const normalizedReferences = normalizeSelectedReferences(payload.selectedReferences)
    const runIdForValidation = uuidv4()
    const validation = await validateSelectedReferencesForRun({
      references: normalizedReferences,
      workspaceStore: this.deps.workspaceStore,
      webSourceStore: this.deps.webSourceStore,
      sendEvent: () => {},
      runId: runIdForValidation
    })
    if (!validation.ok) return { success: false, error: validation.error }

    const mainModel = payload.mainModel || null
    if (!mainModel?.configId || !String(mainModel.modelName || '').trim()) {
      return { success: false, error: '请先在输入框右下角选择主模型' }
    }

    const workspaces = await this.deps.workspaceStore.listWorkspaces()
    if (this.stopping) return { success: false, error: '应用正在退出' }
    if (managed?.session.aborted) return stoppedManagedSubmission
    if (
      this.activeRuns.get(run.id) !== activeRun ||
      activeRun.cancelled ||
      (run.status !== 'running' && run.status !== 'continued') ||
      this.activeApprovals.has(run.id) ||
      this.activeQuestions.has(run.id)
    ) {
      return { success: false, error: '当前运行已结束或正在等待交互，请重新发送消息。' }
    }

    const previousCreatedAt =
      activeRun.run.pendingMessages?.at(-1)?.createdAt ?? activeRun.run.createdAt
    const queued: PendingChatMessage = {
      id: uuidv4(),
      input: payload.input,
      preference: normalizeAiPreference(payload.preference),
      executionPermission: normalizeExecutionPermission(payload.executionPermission),
      mainModel,
      contentNodes: payload.contentNodes,
      selectedReferences: normalizedReferences || [],
      attachments: Array.isArray(payload.attachments) ? payload.attachments : [],
      workspaceRoots: workspaces
        .map((workspace) => String(workspace.root_path || '').trim())
        .filter(Boolean),
      createdAt: Math.max(Date.now(), previousCreatedAt + 1)
    }
    activeRun.run.pendingMessages = [...(activeRun.run.pendingMessages || []), queued]
    if (managed) activeRun.managedMessages.set(queued.id, managed)
    activeRun.run.updatedAt = queued.createdAt
    await this.deps.aiRunStore.saveRun(activeRun.run)
    const userMessage: ChatMessage = {
      id: queued.id,
      partner_id: run.partnerId,
      role: 'user',
      content: queued.input,
      timestamp: queued.createdAt,
      contentNodes: queued.contentNodes,
      selectedReferences: queued.selectedReferences,
      attachments: queued.attachments,
      pending: !managed?.session.aborted || undefined
    }
    return { success: true, queued: true, userMessage }
  }

  private createContextOnlyRun(partnerId: string, message: PendingChatMessage): AiRunRecord {
    return {
      id: `context-${message.id}`,
      partnerId,
      userMessageId: message.id,
      assistantMessageId: `context-assistant-${message.id}`,
      status: 'context_only',
      input: message.input,
      selectedReferences: message.selectedReferences,
      attachments: message.attachments,
      mainModel: message.mainModel,
      modelName: message.mainModel?.modelName,
      preference: message.preference,
      executionPermission: message.executionPermission,
      partialAnswer: '',
      artifacts: [],
      createdAt: message.createdAt,
      updatedAt: message.createdAt,
      finishedAt: message.createdAt
    }
  }

  private async appendContextOnlyMessages(
    messages: PendingChatMessage[],
    partnerId: string,
    displayOnly = false
  ): Promise<void> {
    for (const message of messages) {
      const run = this.createContextOnlyRun(partnerId, message)
      await this.deps.aiRunStore.saveRun(run)
      const existingRecords = await this.deps.chatMessageLogStore.listByRun(run.id)
      if (
        existingRecords.some(
          (record) => record.entry.kind === 'user' && record.entry.messageId === message.id
        )
      ) {
        continue
      }
      await this.deps.chatMessageLogStore.appendBatch({
        partnerId,
        runId: run.id,
        createdAt: message.createdAt,
        entries: [
          {
            kind: 'user',
            messageId: message.id,
            content: displayOnly ? '' : buildBrainUserMessageForInput({
              userInput: message.input,
              preference: message.preference,
              referenceScope: buildReferenceScope({
                contentNodes: message.contentNodes,
                selectedReferences: message.selectedReferences,
                attachments: message.attachments
              }),
              workspaceRoots: message.workspaceRoots,
              runStartedAt: message.createdAt
            }),
            input: message.input,
            context: {
              selectedReferences: message.selectedReferences,
              attachments: message.attachments,
              contentNodes: message.contentNodes,
              ...(displayOnly && { displayOnly: true })
            }
          }
        ]
      })
    }
  }

  private async createQueuedContinuation(
    previous: ActiveRun,
    terminalStatus: 'completed' | 'continued'
  ): Promise<ActiveRun | null> {
    const previousRun = previous.run
    const queued = previousRun.pendingMessages || []
    if (queued.length === 0) return null
    const timestampFloor = Math.max(Date.now(), previousRun.updatedAt, previousRun.finishedAt || 0)
    const ordered = [...queued]
      .sort((left, right) => left.createdAt - right.createdAt)
      .map((message, index) => ({
        ...message,
        createdAt: Math.max(message.createdAt, timestampFloor + index + 1)
      }))
    const latest = ordered[ordered.length - 1]
    if (!latest) return null
    const mainModel = latest.mainModel
    if (!mainModel) return null
    const id = `queued-${latest.id}`
    const continuationRun: AiRunRecord = {
      id,
      partnerId: previousRun.partnerId,
      userMessageId: latest.id,
      assistantMessageId: uuidv4(),
      status: 'running',
      input: latest.input,
      selectedReferences: latest.selectedReferences,
      attachments: latest.attachments,
      modelName: mainModel.modelName,
      mainModel,
      preference: latest.preference,
      executionPermission: latest.executionPermission,
      partialAnswer: '',
      artifacts: [],
      createdAt: latest.createdAt,
      updatedAt: latest.createdAt
    }
    const child: ActiveRun = {
      fileChangeOwnerRunId:
        this.activeRuns.get(previousRun.id)?.fileChangeOwnerRunId || previousRun.id,
      run: continuationRun,
      managed: previous.managedMessages.get(latest.id),
      managedMessages: new Map(),
      telemetryModel: this.deps.telemetryService?.captureRunModel(mainModel),
      contentNodes: latest.contentNodes,
      cancelled: false,
      finalizing: false,
      deleted: false,
      abortController: new AbortController(),
      eventQueue: Promise.resolve(),
      projectionFlushTimer: null,
      pendingUserMessageSubmissions: new Set()
    }

    previousRun.pendingMessages = []
    previous.managedMessages.clear()
    previousRun.status = terminalStatus
    previousRun.updatedAt = Date.now()
    previousRun.finishedAt = previousRun.updatedAt
    if (terminalStatus === 'continued') {
      previousRun.partialAnswer = ''
      previousRun.finalAnswer = undefined
    }
    this.activeRuns.set(id, child)

    const writePriorMessages = this.appendContextOnlyMessages(
      ordered.slice(0, -1),
      previousRun.partnerId
    )
    const savePreviousRun = this.deps.aiRunStore.saveRun(previousRun)
    const saveContinuationRun = this.deps.aiRunStore.saveRun(continuationRun)
    await Promise.all([writePriorMessages, savePreviousRun, saveContinuationRun])
    await this.deps.chatMessageLogStore.appendBatch({
      partnerId: continuationRun.partnerId,
      runId: continuationRun.id,
      createdAt: latest.createdAt,
      entries: [
        {
          kind: 'user',
          messageId: latest.id,
          input: latest.input,
          content: buildBrainUserMessageForInput({
            userInput: latest.input,
            preference: latest.preference,
            referenceScope: buildReferenceScope(latest),
            workspaceRoots: latest.workspaceRoots,
            runStartedAt: latest.createdAt
          }),
          context: {
            contentNodes: latest.contentNodes,
            selectedReferences: latest.selectedReferences,
            attachments: latest.attachments
          }
        }
      ]
    })
    return child
  }

  private async parkQueuedMessages(run: AiRunRecord, recoveringAfterRestart = false): Promise<void> {
    const queued = run.pendingMessages || []
    if (queued.length === 0) return
    const timestampFloor = Math.max(Date.now(), run.updatedAt, run.finishedAt || 0)
    const ordered = [...queued]
      .sort((left, right) => left.createdAt - right.createdAt)
      .map((message, index) => ({
        ...message,
        createdAt: Math.max(message.createdAt, timestampFloor + index + 1)
      }))
    if (recoveringAfterRestart) {
      // A recovered queue has no live session binding.
      for (const message of ordered) {
        await this.appendContextOnlyMessages([message], run.partnerId,
          Boolean(message.mainModel && isManagedModelConfigId(message.mainModel.configId)))
      }
    } else {
      await this.appendContextOnlyMessages(ordered, run.partnerId)
    }
    run.pendingMessages = []
    run.updatedAt = Date.now()
    await this.deps.aiRunStore.saveRun(run)
  }

  private readonly telemetryFinishedRuns = new Set<string>()

  private trackSubmitResult(response: ChatSubmitResponse): void {
    if (response.success) this.deps.telemetryService?.track('message_submitted')
  }

  private trackRunResult(run: AiRunRecord): void {
    if (this.telemetryFinishedRuns.has(run.id)) return
    if (run.status !== 'completed' && run.status !== 'failed' && run.status !== 'cancelled') return
    this.telemetryFinishedRuns.add(run.id)
    const eventId = uuidv5(run.id, '52c2e7d6-091d-4b7a-b148-015eeff1a92c')
    if (run.status === 'failed') {
      const codes: TelemetryFailureCode[] = ['llm_request_failed', 'output_truncated', 'input_too_long', 'runtime_limit', 'internal_error', 'unexpected_error', 'process_interrupted']
      const failureCode = codes.includes(run.failureCode as TelemetryFailureCode) ? run.failureCode as TelemetryFailureCode : 'unexpected_error'
      this.deps.telemetryService?.track('run_finished', { outcome: 'failed', failureCode }, eventId)
    } else if (run.status === 'completed') {
      const model = this.activeRuns.get(run.id)?.telemetryModel
      this.deps.telemetryService?.track('run_finished', { outcome: 'completed', ...(model && { model }) }, eventId)
    } else {
      this.deps.telemetryService?.track('run_finished', { outcome: 'cancelled' }, eventId)
    }
  }

  public async cancelRun(runId: string): Promise<AiRunCancelResponse> {
    const normalizedRunId = String(runId || '').trim()
    const entry = this.activeRuns.get(normalizedRunId)
    if (!entry || entry.finalizing) return { success: false, error: '当前运行已结束' }
    await this.stopRun(entry)
    return { success: true }
  }

  public hasManagedSessionWork(session: AbortSignal): boolean {
    return [...this.pendingManagedSubmissions].some(binding => binding.session === session) ||
      [...this.activeRuns.values()].some(entry => !entry.cancelled &&
        (entry.managed?.session === session && isActiveRunRecord(entry.run) ||
          [...entry.managedMessages.values()].some(binding => binding.session === session)))
  }

  public async stopManagedSession(session: AbortSignal): Promise<void> {
    if (!session.aborted) return
    const work: Promise<void>[] = []
    for (const entry of this.activeRuns.values()) {
      if (entry.managed?.session === session && isActiveRunRecord(entry.run)) {
        work.push(this.stopRun(entry))
      } else if ([...entry.managedMessages.values()].some(binding => binding.session === session)) {
        work.push(this.queueRunOperation(entry.run.id, () => this.parkExpiredManagedMessages(entry)))
      }
    }
    const results = await Promise.allSettled(work)
    for (const result of results) {
      if (result.status === 'rejected') console.error('[CHAT-RUN] account task cleanup failed:', result.reason)
    }
  }

  private async parkExpiredManagedMessages(entry: ActiveRun): Promise<void> {
    const pending = entry.run.pendingMessages || []
    const expired = pending.filter(message => entry.managedMessages.get(message.id)?.session.aborted)
    if (!expired.length) return
    // Keep the submitted text visible without adding it to future model context.
    await this.appendContextOnlyMessages(expired, entry.run.partnerId, true)
    const expiredIds = new Set(expired.map(message => message.id))
    entry.run.pendingMessages = entry.run.pendingMessages?.filter(message => !expiredIds.has(message.id))
    for (const id of expiredIds) entry.managedMessages.delete(id)
    await this.deps.aiRunStore.saveRun(entry.run)
    this.broadcastEvent({ type: 'run_pending_messages_parked', runId: entry.run.id, messageIds: [...expiredIds] })
  }

  private async stopRun(entry: ActiveRun): Promise<void> {
    if (entry.cancelled) return
    const runId = entry.run.id
    entry.cancelled = true
    entry.abortController.abort()
    const question = this.activeQuestions.get(runId)
    question?.resolve({ accepted: false, error: '已取消' })
    this.activeQuestions.delete(runId)
    await Promise.all([terminalSessionManager.stopByRun(runId), this.closeApprovalQueue(runId, '已取消')])
  }

  public async submitHumanInteraction(
    payload: AiRunHumanInteractionRequest
  ): Promise<AiRunHumanInteractionResponse> {
    const runId = String(payload?.runId || '').trim()
    const pending = this.activeQuestions.get(runId)
    if (!pending) return { success: false, error: '当前运行没有待回答问题' }
    if (pending.interactionId !== payload.interactionId) {
      return { success: false, error: 'interaction not found' }
    }
    const answers = Array.isArray(payload.answers?.answers) ? payload.answers.answers : []
    if (answers.length !== pending.questions.length)
      return { success: false, error: '每个问题都必须回答' }
    const questionIds = new Set(pending.questions.map((question) => question.id))
    const seenAnswerIds = new Set<string>()
    for (const answer of answers) {
      if (
        !answer ||
        !questionIds.has(answer.questionId) ||
        seenAnswerIds.has(answer.questionId) ||
        !Array.isArray(answer.selectedOptionIds)
      ) {
        return { success: false, error: '答案格式无效' }
      }
      seenAnswerIds.add(answer.questionId)
      const question = pending.questions.find((item) => item.id === answer.questionId)
      const optionIds = new Set(question?.options?.map((option) => option.id) || [])
      if (answer.selectedOptionIds.some((id) => !optionIds.has(id))) {
        return { success: false, error: '存在无效选项' }
      }
      if (question && !question.multiSelect && answer.selectedOptionIds.length > 1) {
        return { success: false, error: '单选问题只能选择一个选项' }
      }
      if (answer.selectedOptionIds.length === 0 && !String(answer.userText || '').trim()) {
        return { success: false, error: '请选择选项或输入回复' }
      }
    }
    await this.queueRunEvent(runId, {
      type: 'human_interaction_resolved',
      runId,
      taskId: pending.taskId,
      interactionId: pending.interactionId,
      kind: 'question',
      result: JSON.parse(JSON.stringify(payload.answers)) as JsonObject,
      resolvedAt: Date.now()
    })
    this.activeQuestions.delete(runId)
    await this.advanceApprovalQueue(runId)
    pending.resolve({ accepted: true, result: payload.answers })
    return { success: true }
  }

  public async decideApprovalBatch(
    payload: AiRunApprovalBatchDecisionRequest
  ): Promise<AiRunApprovalBatchDecisionResponse> {
    const runId = String(payload?.runId || '').trim()
    const batchId = String(payload?.batchId || '').trim()
    if (!runId || !batchId) return { success: false, error: 'runId and batchId are required' }

    return this.queueRunOperation(runId, async () => {
      const run = await this.getMutableRun(runId)
      const queue = this.activeApprovals.get(runId) || []
      const pending = queue.find((item) => item.event.batchId === run?.pendingApproval?.batchId)
      if (
        !run ||
        !pending ||
        this.activeRuns.get(runId)?.cancelled ||
        pending.abortSignal?.aborted
      ) {
        return { success: false, error: '当前审批已结束' }
      }
      if (pending.event.batchId !== batchId)
        return { success: false, error: 'approval batch not found' }
      const decisions = Array.isArray(payload.decisions) ? payload.decisions : []
      const itemIds = new Set(pending.event.items.map((item) => item.itemId))
      if (
        decisions.length !== itemIds.size ||
        decisions.some(
          (decision) =>
            !itemIds.delete(decision.itemId) ||
            !['approve', 'reject', 'guide'].includes(decision.action) ||
            (decision.action === 'guide' && !decision.message?.trim())
        )
      )
        return { success: false, error: 'invalid approval decisions' }
      const normalizedDecisions = decisions.map((decision) => ({
        itemId: decision.itemId,
        action: decision.action,
        message: decision.message?.trim()
      }))
      const next = queue.find((item) => item !== pending && !item.abortSignal?.aborted)
      try {
        const persisted = await this.deps.aiRunStore.decideApprovalBatchTransaction({
          runId,
          request: { runId, batchId, decisions: normalizedDecisions },
          source: pending.event.source,
          nextApproval: next?.event
        })
        if (!persisted.ok || !persisted.run)
          return { success: false, error: persisted.error || 'approval failed' }
        this.applyApprovalSnapshot(run, persisted.run)
      } catch (error) {
        return { success: false, error: error instanceof Error ? error.message : String(error) }
      }
      this.removeApproval(runId, pending)
      this.broadcastEvent({
        type: 'approval_batch_decision',
        runId,
        taskId: pending.event.taskId,
        batchId,
        source: pending.event.source,
        decisions: normalizedDecisions,
        decidedAt: Date.now(),
        internal: pending.event.internal,
        stage: pending.event.stage
      })
      if (next) this.broadcastEvent(next.event)
      pending.settle({ accepted: true, decisions: normalizedDecisions })
      return { success: true }
    })
  }

  private async buildRunSnapshot(run: AiRunRecord) {
    const records = await this.deps.chatMessageLogStore.listByRun(run.id)
    return {
      run,
      messageLogRecords: records,
      pendingApproval: run.pendingApproval,
      pendingInteraction: run.pendingInteraction
    }
  }

  private logSlowChatQuery(
    label: string,
    startedAt: number,
    metadata: Record<string, unknown>
  ): void {
    const durationMs = Date.now() - startedAt
    if (durationMs < 300 || process.env.NODE_ENV === 'production') return
    console.debug('[CHAT-PERF]', { label, durationMs, ...metadata })
  }

  private async submitAi(
    payload: Awaited<ReturnType<typeof resolveUserContent>>,
    managed?: ManagedRunBinding
  ): Promise<ChatSubmitResponse> {
    const partnerHasActiveRun = Array.from(this.activeRuns.values()).some(
      (entry) => entry.run.partnerId === payload.partnerId
    )
    if (partnerHasActiveRun) {
      return { success: false, error: '当前伙伴已有运行中的任务，请等待完成后再发送。' }
    }
    const partner = await this.deps.partnerStore.getPartner(payload.partnerId)
    if (!partner) return { success: false, error: 'partner not found' }
    const normalizedReferences = normalizeSelectedReferences(payload.selectedReferences)
    const attachments = Array.isArray(payload.attachments) ? payload.attachments : []
    const mainModel = payload.mainModel || null
    const modelName = String(mainModel?.modelName || '').trim()
    const preference = normalizeAiPreference(payload.preference)
    const executionPermission = normalizeExecutionPermission(payload.executionPermission)
    if (!mainModel?.configId || !modelName) {
      return {
        success: false,
        error: '请先在输入框右下角选择主模型'
      }
    }

    const runId = uuidv4()
    const validation = await validateSelectedReferencesForRun({
      references: normalizedReferences,
      workspaceStore: this.deps.workspaceStore,
      webSourceStore: this.deps.webSourceStore,
      sendEvent: () => {},
      runId
    })
    if (!validation.ok) return { success: false, error: validation.error }
    if (this.stopping) return { success: false, error: '应用正在退出' }
    if (managed?.session.aborted) return stoppedManagedSubmission

    const createdAt = Date.now()
    const userMessage: ChatMessage = {
      id: uuidv4(),
      partner_id: payload.partnerId,
      role: 'user',
      content: payload.input,
      timestamp: createdAt,
      contentNodes: payload.contentNodes,
      selectedReferences: normalizedReferences,
      attachments,
      error: false
    }
    const assistantMessage: ChatMessage = {
      id: uuidv4(),
      partner_id: payload.partnerId,
      role: 'assistant',
      userMessageId: userMessage.id,
      content: '',
      timestamp: createdAt + 1
    }
    const run: AiRunRecord = {
      id: runId,
      partnerId: payload.partnerId,
      userMessageId: userMessage.id,
      assistantMessageId: assistantMessage.id,
      status: 'running',
      input: payload.input,
      selectedReferences: normalizedReferences,
      attachments,
      modelName,
      mainModel,
      preference,
      executionPermission,
      partialAnswer: '',
      artifacts: [],
      createdAt,
      updatedAt: createdAt
    }

    await this.deps.aiRunStore.saveRun(run)

    const workspaces = await this.deps.workspaceStore.listWorkspaces()
    await this.deps.chatMessageLogStore.appendBatch({
      partnerId: run.partnerId,
      runId: run.id,
      createdAt,
      entries: [
        {
          kind: 'user',
          messageId: userMessage.id,
          input: payload.input,
          content: buildBrainUserMessageForInput({
            userInput: payload.input,
            preference,
            runStartedAt: createdAt,
            workspaceRoots: workspaces
              .map((workspace) => workspace.root_path || '')
              .filter(Boolean),
            referenceScope: buildReferenceScope({
              contentNodes: payload.contentNodes,
              selectedReferences: normalizedReferences,
              attachments
            })
          }),
          context: {
            contentNodes: payload.contentNodes,
            selectedReferences: normalizedReferences || [],
            attachments
          }
        }
      ]
    })

    const activeRun: ActiveRun = {
      run,
      managed,
      managedMessages: new Map(),
      telemetryModel: this.deps.telemetryService?.captureRunModel(mainModel),
      contentNodes: payload.contentNodes,
      cancelled: false,
      finalizing: false,
      deleted: false,
      abortController: new AbortController(),
      eventQueue: Promise.resolve(),
      projectionFlushTimer: null,
      pendingUserMessageSubmissions: new Set()
    }
    this.activeRuns.set(runId, activeRun)
    if (managed?.session.aborted) await this.stopRun(activeRun)

    if (this.deps.autoStartRuns !== false) {
      this.launchRun(runId)
    }

    return {
      success: true,
      userMessage,
      assistantMessage,
      run
    }
  }

  private launchRun(runId: string): void {
    if (this.stopping) return
    const execution = this.startAiRun(runId)
      .catch((error) => {
        console.error('[CHAT-RUN] start failed:', error)
      })
      .finally(() => this.executions.delete(runId))
    this.executions.set(runId, execution)
  }

  private async startAiRun(runId: string): Promise<void> {
    const entry = this.activeRuns.get(runId)
    if (!entry) return
    const { run } = entry
    const sendEvent = (event: AiRunEvent): void => {
      void this.queueRunEvent(runId, event)
    }
    const partner = await this.deps.partnerStore.getPartner(run.partnerId)
    const workspaceRoots = (await this.deps.workspaceStore.listWorkspaces())
      .map((workspace) => String(workspace.root_path || '').trim())
      .filter(Boolean)
    await this.queueRunEvent(runId, {
      type: 'run_started',
      runId,
      partnerId: run.partnerId,
      createdAt: Date.now(),
      input: run.input
    })

    const scheduledTaskService =
      typeof this.deps.scheduledTaskService === 'function'
        ? this.deps.scheduledTaskService()
        : this.deps.scheduledTaskService

    try {
      const humanRuntimeOverrides = await this.deps.resolveHumanRuntimeOverrides?.(run)
      if (this.stopping) return
      const execute = () => AiRunService.getInstance().run(
        {
          runId,
          ownerRunId: entry.fileChangeOwnerRunId || runId,
          partnerId: run.partnerId,
          partnerName: partner?.name || PRODUCT_NAME_ZH,
          userMessageId: run.userMessageId,
          assistantMessageId: run.assistantMessageId,
          input: run.input,
          selectedReferences: run.selectedReferences,
          attachments: run.attachments,
          contentNodes: entry.contentNodes,
          mainModel: run.mainModel,
          preference: run.preference,
          executionPermission: run.executionPermission,
          workspaceRoots
        },
        {
          modelConfig: entry.managed?.modelConfig,
          releaseRun: (executionRunId) => this.deps.runResourceManager.releaseRun(executionRunId),
          llmStore: this.deps.llmStore,
          partnerStore: this.deps.partnerStore,
          chatMessageLogStore: this.deps.chatMessageLogStore,
          subagentStore: this.deps.subagentStore,
          documentsStore: this.deps.documentsStore,
          embeddingService: this.deps.embeddingService,
          ensureEmbeddingReady: this.deps.ensureEmbeddingReady,
          hasRunningKnowledgeIndexJob: async () =>
            await this.deps.workspaceIndexJobStore.hasRunningPrepareJob(),
          docxApplyService: this.deps.docxApplyService,
          saveFileChangeRecord: async (record) => {
            await this.deps.aiFileChangeService.saveRecord(record)
          },
          listFileChangeRecords: async (request) =>
            (await this.deps.aiFileChangeService.listRecords(request)).items,
          isCancelled: () => this.stopping || Boolean(this.activeRuns.get(runId)?.cancelled),
          prepareFileChangeFinalization: (allowContinuation) =>
            this.prepareFileChangeFinalization(runId, allowContinuation),
          hasPendingUserMessages: () => this.hasPendingContinuation(entry),
          waitForPendingUserMessageSubmissions: async () =>
            await this.waitForPendingUserMessageSubmissions(runId),
          abortSignal: this.activeRuns.get(runId)?.abortController.signal,
          sendEvent,
          recordLlmIo: this.deps.recordLlmIo,
          recordContextBudget: (snapshot) => {
            if (
              entry.deleted ||
              this.activeRuns.get(runId) !== entry ||
              (entry.cancelled && snapshot.basis !== 'post_compaction')
            ) return
            this.contextUsageSamples.set(
              run.partnerId,
              selectContextUsageSample(this.contextUsageSamples.get(run.partnerId), {
                model: run.mainModel ?? null,
                snapshot
              })
            )
          },
          llmDriver: this.deps.llmDriver,
          requestApprovalBatch: async (request) => await this.requestApprovalBatch(runId, request),
          requestUserQuestion: async (request) => await this.requestUserQuestion(runId, request),
          browserUseService: this.deps.browserUseService,
          webCrawlerService: this.deps.webCrawlerService,
          scheduledTaskService,
          partnerMemory: this.deps.partnerMemory,
          userSkillService: this.deps.userSkillService,
          humanRuntimeOverrides
        }
      )

      let result = await execute()
      while (result.status === 'continued' && !entry.cancelled && !this.stopping) {
        await this.flushRunEvents(runId)
        if (entry.cancelled || this.stopping) break
        run.status = 'continued'
        run.artifacts = result.finalArtifacts.reduce(appendArtifact, run.artifacts || [])
        run.updatedAt = Date.now()
        await this.deps.aiRunStore.saveRun(run)
        await this.queueRunEvent(runId, { type: 'run_completed', runId })
        if (entry.run.status !== 'running') return
        if (entry.cancelled || this.stopping) break
        // The queued continuation was withdrawn after the graph yielded. Keep the original task.
        result = await execute()
      }
      await this.flushRunEvents(runId)
      if (this.stopping) return
      if (this.activeRuns.get(runId)?.cancelled && result.status !== 'cancelled') {
        await this.queueRunEvent(runId, { type: 'run_cancelled', runId })
        return
      }
      if (result.status === 'cancelled') {
        await this.queueRunEvent(runId, {
          type: 'run_cancelled',
          runId
        })
        return
      }

      if (result.status === 'failed') {
        this.deps.errorLogService?.write({
          module: 'ai-run',
          error: result.error || 'AI run failed',
          context: {
            source: result.failureSource,
            code: result.failureCode,
            rawMessage: result.failureRawMessage
          }
        })
        // run_failed 已由 AiRunService 唯一发送，这里不再补发。
        return
      }

      const completedRun = await this.getMutableRun(runId)
      if (completedRun && !completedRun.finalAnswer) {
        await this.queueRunEvent(runId, {
          type: 'answer_completed',
          runId,
          taskId: runId,
          text: result.finalDeliveryMarkdown || completedRun.partialAnswer || '',
          stage: 'human_brain'
        })
      }
      await this.flushRunEvents(runId)
      await this.queueRunEvent(runId, { type: 'run_completed', runId })
    } catch (error) {
      if (this.stopping) return
      if (this.activeRuns.get(runId)?.cancelled) {
        await this.queueRunEvent(runId, {
          type: 'run_cancelled',
          runId
        })
        return
      }
      console.error('[CHAT-RUN] unexpected failure:', error)
      this.deps.errorLogService?.write({
        module: 'ai-run',
        error: error instanceof Error ? error : String(error),
        context: { source: 'unexpected' }
      })
      const failure = classifyThrownErrorToAiRunFailure(error)
      const presentation = resolveAiRunFailurePresentation(failure.failureCode, failure.rawMessage, failure.providerCode)
      const failureSource = presentation.source === 'user' ? 'internal' : presentation.source
      await this.queueRunEvent(runId, {
        type: 'run_failed',
        runId,
        source: failureSource,
        message: presentation.message,
        rawMessage: presentation.rawMessage,
        httpStatus: failure.httpStatus,
        providerCode: failure.providerCode,
        code: failure.failureCode
      })
    } finally {
      await this.deps.runResourceManager.releaseRun(runId)
      await this.closeApprovalQueue(runId, 'run closed')
      const question = this.activeQuestions.get(runId)
      question?.resolve({ accepted: false, error: 'run closed' })
      this.activeQuestions.delete(runId)
      if (this.stopping) await this.flushInterruptedRun(entry)
      else await this.flushRunEvents(runId)
      this.clearProjectionFlush(runId)
      this.activeRuns.delete(runId)
    }
  }

  private applyApprovalSnapshot(run: AiRunRecord, saved: AiRunRecord): void {
    run.status = saved.status
    run.pendingApproval = saved.pendingApproval
    run.pendingInteraction = saved.pendingInteraction
    run.updatedAt = saved.updatedAt
  }

  private removeApproval(runId: string, pending: ActiveApproval): void {
    const queue = (this.activeApprovals.get(runId) || []).filter((item) => item !== pending)
    if (queue.length) this.activeApprovals.set(runId, queue)
    else this.activeApprovals.delete(runId)
  }

  private async advanceApprovalQueue(runId: string): Promise<void> {
    await this.queueRunOperation(runId, async () => {
      const run = await this.getMutableRun(runId)
      if (!run || this.activeRuns.get(runId)?.cancelled) return
      const next = this.activeApprovals.get(runId)?.find((item) => !item.abortSignal?.aborted)
      if (run.pendingInteraction) {
        if (run.pendingInteraction.kind === 'question') {
          const status = next ? 'waiting_approval' : 'waiting_human'
          if (run.status !== status) {
            const saved = await this.deps.aiRunStore.saveApprovalTransition({
              runId,
              status,
              entries: []
            })
            this.applyApprovalSnapshot(run, saved)
          }
        }
        return
      }
      if (!next) return
      const saved = await this.deps.aiRunStore.saveApprovalTransition({
        runId,
        pendingApproval: next.event,
        entries: []
      })
      this.applyApprovalSnapshot(run, saved)
      this.broadcastEvent(next.event)
    })
  }

  private async cancelApproval(
    runId: string,
    pending: ActiveApproval,
    reason: string,
    advance = true
  ): Promise<void> {
    await this.queueRunOperation(runId, async () => {
      const queue = this.activeApprovals.get(runId) || []
      if (!queue.includes(pending)) return
      const run = await this.getMutableRun(runId)
      const visible = run?.pendingApproval?.batchId === pending.event.batchId
      const next =
        advance && !this.activeRuns.get(runId)?.cancelled
          ? queue.find((item) => item !== pending && !item.abortSignal?.aborted)
          : undefined
      try {
        if (run) {
          const saved = await this.deps.aiRunStore.saveApprovalTransition({
            runId,
            pendingApproval: visible ? next?.event || null : undefined,
            status:
              !visible && this.activeQuestions.has(runId)
                ? queue.some((item) => item !== pending && !item.abortSignal?.aborted)
                  ? 'waiting_approval'
                  : 'waiting_human'
                : undefined,
            entries: [
              {
                kind: 'annotation',
                eventType: 'approval_cancelled',
                payload: {
                  batchId: pending.event.batchId,
                  taskId: pending.event.taskId,
                  source: pending.event.source,
                  reason
                }
              }
            ]
          })
          this.applyApprovalSnapshot(run, saved)
        }
        if (visible)
          this.broadcastEvent({
            type: 'approval_batch_cancelled',
            runId,
            taskId: pending.event.taskId,
            batchId: pending.event.batchId,
            source: pending.event.source,
            reason,
            cancelledAt: Date.now()
          })
        if (visible && next) this.broadcastEvent(next.event)
      } finally {
        this.removeApproval(runId, pending)
        pending.settle({ accepted: false, error: reason })
      }
    })
  }

  private async closeApprovalQueue(runId: string, reason: string): Promise<void> {
    const queue = [...(this.activeApprovals.get(runId) || [])]
    const results = await Promise.allSettled(
      queue.map((pending) => this.cancelApproval(runId, pending, reason, false))
    )
    for (const result of results)
      if (result.status === 'rejected')
        console.error('[CHAT-RUN] approval queue cleanup failed:', result.reason)
  }

  private async requestApprovalBatch(
    runId: string,
    request: AiApprovalBatchRequest
  ): Promise<AiApprovalBatchResult> {
    const entry = this.activeRuns.get(runId)
    const signal = request.abortSignal || entry?.abortController.signal
    if (!entry || entry.finalizing || entry.cancelled || entry.deleted || signal?.aborted) {
      return { accepted: false, error: '当前运行已结束' }
    }
    const run = entry.run
    if (run.executionPermission === 'full_access') {
      return {
        accepted: true,
        decisions: request.items.map((item) => ({ itemId: item.itemId, action: 'approve' }))
      }
    }
    if (this.activeApprovals.get(runId)?.some((item) => item.event.batchId === request.batchId)) {
      return { accepted: false, error: 'duplicate approval batch' }
    }
    const event: Extract<AiRunEvent, { type: 'approval_batch_required' }> = {
      type: 'approval_batch_required',
      runId,
      taskId: request.taskId,
      batchId: request.batchId,
      items: request.items,
      source: request.source,
      createdAt: Date.now(),
      internal: request.internal,
      stage: request.stage
    }
    let pending: ActiveApproval
    const result = new Promise<AiApprovalBatchResult>((resolve) => {
      const cancel = (): void => {
        void this.cancelApproval(runId, pending, '已取消').catch((error) => {
          console.error('[CHAT-RUN] approval cancellation failed:', error)
        })
      }
      pending = {
        event,
        abortSignal: signal,
        settle: (value) => {
          signal?.removeEventListener('abort', cancel)
          resolve(value)
        }
      }
      // Register the executor before a card can be published or a user can reply.
      this.activeApprovals.set(runId, [...(this.activeApprovals.get(runId) || []), pending])
      signal?.addEventListener('abort', cancel, { once: true })
    })
    try {
      await this.queueRunOperation(runId, async () => {
        if (signal?.aborted || this.activeRuns.get(runId)?.cancelled) return
        const current = await this.getMutableRun(runId)
        if (!current) throw new Error('run not found')
        const visible = !current.pendingInteraction && !this.activeQuestions.has(runId)
        const saved = await this.deps.aiRunStore.saveApprovalTransition({
          runId,
          pendingApproval: visible ? event : undefined,
          status: 'waiting_approval',
          entries: [
            {
              kind: 'annotation',
              eventType: 'approval_requested',
              payload: {
                batchId: event.batchId,
                taskId: event.taskId,
                source: event.source,
                items: event.items
              }
            }
          ]
        })
        this.applyApprovalSnapshot(current, saved)
        if (visible) this.broadcastEvent(event)
      })
      if (signal?.aborted || this.activeRuns.get(runId)?.cancelled) {
        await this.cancelApproval(runId, pending!, '已取消')
      }
    } catch (error) {
      this.removeApproval(runId, pending!)
      pending!.settle({
        accepted: false,
        error: error instanceof Error ? error.message : String(error)
      })
      await this.advanceApprovalQueue(runId)
    }
    return result
  }

  private async requestUserQuestion(
    runId: string,
    request: {
      taskId: string
      interactionId: string
      toolCallId: string
      questions: UserQuestion[]
      stage?: AiRunEvent['stage']
    }
  ): Promise<
    { accepted: true; result: AskUserQuestionResult } | { accepted: false; error: string }
  > {
    if (this.activeQuestions.has(runId) || this.activeApprovals.has(runId)) {
      return { accepted: false, error: '已有待处理的人机交互' }
    }
    const interaction: PendingHumanInteraction = {
      kind: 'question',
      interactionId: request.interactionId,
      toolCallId: request.toolCallId,
      questions: request.questions
    }
    const resultPromise = new Promise<
      { accepted: true; result: AskUserQuestionResult } | { accepted: false; error: string }
    >((resolve) => {
      this.activeQuestions.set(runId, {
        interactionId: request.interactionId,
        taskId: request.taskId,
        toolCallId: request.toolCallId,
        questions: request.questions,
        resolve: (result) => {
          this.activeQuestions.delete(runId)
          resolve(result)
        }
      })
    })
    try {
      await this.queueRunEvent(runId, {
        type: 'human_interaction_required',
        runId,
        taskId: request.taskId,
        interactionId: request.interactionId,
        interaction,
        createdAt: Date.now(),
        stage: request.stage
      })
    } catch (error) {
      const pending = this.activeQuestions.get(runId)
      pending?.resolve({
        accepted: false,
        error: error instanceof Error ? error.message : String(error)
      })
    }
    return await resultPromise
  }

  private queueRunOperation<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const entry = this.activeRuns.get(runId)
    const next = (entry?.eventQueue || Promise.resolve()).catch(() => {}).then(operation)
    if (entry)
      entry.eventQueue = next.then(
        () => {},
        (error) => {
          console.error('[CHAT-RUN] event queue failed:', error)
        }
      )
    return next
  }

  private queueRunEvent(runId: string, event: AiRunEvent): Promise<void> {
    if (this.stopping || this.activeRuns.get(runId)?.deleted) return Promise.resolve()
    return this.queueRunOperation(runId, () => this.persistProjectAndBroadcastEvent(runId, event))
  }

  private async flushRunEvents(runId: string): Promise<void> {
    const entry = this.activeRuns.get(runId)
    if (entry) await entry.eventQueue.catch(() => {})
  }

  private async persistProjectAndBroadcastEvent(runId: string, event: AiRunEvent): Promise<void> {
    const entry = this.activeRuns.get(runId)
    if (entry?.deleted) return
    const isTerminalEvent =
      event.type === 'run_completed' ||
      event.type === 'run_failed' ||
      event.type === 'run_cancelled'
    if (isTerminalEvent && entry) {
      entry.finalizing = true
      await this.waitForPendingUserMessageSubmissions(runId)
    }
    const run = await this.getMutableRun(runId)
    if (!run || entry?.deleted) return
    if (entry && isTerminalEvent) {
      // Scope changes can occur during SQLite writes. Filter again before synchronously moving the queue.
      while (run.pendingMessages?.some(message => entry.managedMessages.get(message.id)?.session.aborted)) {
        await this.parkExpiredManagedMessages(entry)
      }
    }
    if (entry?.deleted) return
    if (entry?.managed?.session.aborted && isTerminalEvent) {
      entry.cancelled = true
    }
    const projectedEvent: AiRunEvent = isTerminalEvent && entry?.cancelled
      ? { type: 'run_cancelled', runId } : event
    const isCancelledChild = event.type === 'subagent_updated' && event.update.status === 'cancelled'
    if (
      entry?.managed?.session.aborted &&
      !isTerminalEvent &&
      !isCancelledChild &&
      event.type !== 'run_started'
    ) return
    if (entry && projectedEvent.type === 'run_completed' && run.status === 'continued' && !run.pendingMessages?.length) {
      run.status = 'running'
      entry.finalizing = false
      await this.deps.aiRunStore.saveRun(run)
      return
    }
    let continuation: ActiveRun | null = null
    const discardUnstartedContinuation = (): void => {
      if (!continuation) return
      continuation.deleted = true
      continuation.cancelled = true
      continuation.abortController.abort()
      this.clearProjectionFlush(continuation.run.id)
      this.activeRuns.delete(continuation.run.id)
      continuation = null
    }
    if (projectedEvent.type === 'run_cancelled' || projectedEvent.type === 'run_failed') {
      await this.parkQueuedMessages(run)
    } else if (entry && projectedEvent.type === 'run_completed' && (run.pendingMessages?.length || 0) > 0) {
      continuation = await this.createQueuedContinuation(
        entry,
        run.status === 'continued' ? 'continued' : 'completed'
      )
    }
    if (entry?.deleted) {
      discardUnstartedContinuation()
      return
    }
    await this.projectEvent(runId, run, projectedEvent)
    if (entry?.deleted) {
      discardUnstartedContinuation()
      return
    }
    if (
      projectedEvent.type === 'human_interaction_required' &&
      projectedEvent.interaction.kind === 'question'
    ) {
      try {
        await this.deps.onQuestionRequired?.(run, projectedEvent.interactionId)
      } catch (error) {
        console.error('[CHAT-RUN] question notification failed:', error)
      }
    }
    if (
      (projectedEvent.type === 'run_completed' ||
        projectedEvent.type === 'run_failed' ||
        projectedEvent.type === 'run_cancelled') &&
      (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled')
    ) {
      try {
        this.trackRunResult(run)
        await this.deps.onRunTerminal?.(run, run.status)
      } catch (error) {
        console.error('[CHAT-RUN] terminal notification failed:', error)
      }
    }
    if (entry?.deleted) {
      discardUnstartedContinuation()
      return
    }
    if (
      projectedEvent.type === 'run_completed' ||
      projectedEvent.type === 'run_failed' ||
      projectedEvent.type === 'run_cancelled'
    ) {
      projectedEvent.finishedAt = run.finishedAt
    }
    this.broadcastEvent(projectedEvent)
    if (continuation && this.deps.autoStartRuns !== false) {
      this.launchRun(continuation.run.id)
    }
  }

  private async getMutableRun(runId: string): Promise<AiRunRecord | null> {
    const entry = this.activeRuns.get(runId)
    if (entry) return entry.run
    return await this.deps.aiRunStore.getRun(runId)
  }

  private async projectEvent(runId: string, run: AiRunRecord, event: AiRunEvent): Promise<void> {
    // Child streaming and request markers only affect live presentation, never the owner run row.
    if (event.type === 'subagent_stream' || event.type === 'llm_request_state') return
    const entry = this.activeRuns.get(runId)
    const now = Date.now()
    const saveImmediately = event.type !== 'answer_token'

    if (event.type === 'assistant_brain_stream_started') {
      run.partialAnswer = ''
      run.partialAnswerRole = 'answer'
      run.updatedAt = now
    } else if (event.type === 'assistant_brain_stream_delta') {
      run.partialAnswer = `${run.partialAnswer || ''}${event.text}`
      run.updatedAt = now
      this.scheduleProjectionFlush(runId)
    } else if (event.type === 'assistant_brain_stream_reset') {
      run.partialAnswer = ''
      run.partialAnswerRole = 'answer'
      run.updatedAt = now
    } else if (event.type === 'assistant_brain_stream_classified') {
      run.partialAnswerRole = 'thought'
      run.updatedAt = now
    } else if (event.type === 'assistant_brain_stream_completed') {
      run.partialAnswerRole = event.role
      run.partialAnswer = event.text
      run.updatedAt = now
    } else if (event.type === 'assistant_process_thought') {
      run.partialAnswer = ''
      run.partialAnswerRole = 'answer'
      run.updatedAt = now
    } else if (event.type === 'answer_token') {
      run.partialAnswer = `${run.partialAnswer || ''}${event.token}`
      run.partialAnswerRole = 'answer'
      run.updatedAt = now
      this.scheduleProjectionFlush(runId)
    } else if (event.type === 'answer_completed') {
      run.partialAnswer = event.text
      run.partialAnswerRole = 'answer'
      run.finalAnswer = event.text
      run.updatedAt = now
    } else if (event.type === 'file_artifact') {
      run.artifacts = appendArtifact(run.artifacts, {
        kind: 'file',
        capability: event.capability,
        path: event.path,
        fileName: event.fileName,
        operation: event.operation,
        applyId: event.applyId
      })
      run.updatedAt = now
    } else if (event.type === 'approval_batch_required') {
      run.status = 'waiting_approval'
      run.pendingApproval = event
      run.pendingInteraction = {
        kind: 'approval',
        interactionId: event.batchId,
        batchId: event.batchId,
        items: event.items,
        source: event.source
      }
      run.updatedAt = now
    } else if (
      (event.type === 'approval_batch_decision' || event.type === 'approval_batch_cancelled') &&
      run.pendingApproval?.batchId === event.batchId
    ) {
      run.status = 'running'
      run.pendingApproval = undefined
      run.pendingInteraction = undefined
      run.updatedAt = now
    } else if (event.type === 'human_interaction_required') {
      run.status = this.activeApprovals.has(runId) ? 'waiting_approval' : 'waiting_human'
      run.pendingInteraction = event.interaction
      run.updatedAt = now
    } else if (event.type === 'human_interaction_resolved') {
      run.status = this.activeApprovals.has(runId) ? 'waiting_approval' : 'running'
      run.pendingInteraction = undefined
      run.updatedAt = now
    } else if (event.type === 'run_completed') {
      run.status =
        run.status === 'failed' || run.status === 'cancelled' || run.status === 'continued'
          ? run.status
          : 'completed'
      run.pendingApproval = undefined
      run.pendingInteraction = undefined
      run.updatedAt = now
      run.finishedAt = now
    } else if (event.type === 'run_failed') {
      run.status = 'failed'
      run.failureCode = event.code
      run.pendingApproval = undefined
      run.pendingInteraction = undefined
      run.error = event.message
      run.failureRawMessage = event.rawMessage
      run.updatedAt = now
      run.finishedAt = now
      const content = run.partialAnswer
        ? `${run.partialAnswer}\n\n失败：${event.message}`
        : `失败：${event.message}`
      run.partialAnswer = content
      run.finalAnswer = content
    } else if (event.type === 'run_cancelled') {
      run.status = 'cancelled'
      run.failureCode = 'user_cancelled'
      run.pendingApproval = undefined
      run.pendingInteraction = undefined
      run.error = undefined
      run.failureRawMessage = undefined
      run.updatedAt = now
      run.finishedAt = now
      run.finalAnswer = undefined
    } else if (event.type === 'run_warning') {
      run.updatedAt = now
    } else {
      run.updatedAt = now
    }

    if (entry) entry.run = run
    if (saveImmediately) {
      this.clearProjectionFlush(runId)
      await this.deps.aiRunStore.saveRun(run)
    }
  }

  private scheduleProjectionFlush(runId: string): void {
    const entry = this.activeRuns.get(runId)
    if (!entry || entry.projectionFlushTimer) return
    entry.projectionFlushTimer = setTimeout(() => {
      entry.projectionFlushTimer = null
      void this.deps.aiRunStore.saveRun(entry.run).catch((error) => {
        console.error('[CHAT-RUN] partial projection save failed:', error)
      })
    }, PARTIAL_SAVE_DELAY_MS)
  }

  private clearProjectionFlush(runId: string): void {
    const entry = this.activeRuns.get(runId)
    if (!entry?.projectionFlushTimer) return
    clearTimeout(entry.projectionFlushTimer)
    entry.projectionFlushTimer = null
  }

  private broadcastEvent(event: AiRunEvent): void {
    if (this.deps.broadcastEvent) {
      this.deps.broadcastEvent(event)
      return
    }
    BrowserWindow.getAllWindows().forEach((window) => {
      if (!window.webContents.isDestroyed()) {
        window.webContents.send('ai-run-event', event)
      }
    })
  }
}
