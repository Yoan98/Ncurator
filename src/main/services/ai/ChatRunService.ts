import type { ComputerUseService } from '../computerUse/ComputerUseService'
import type { AiSubagentStore } from '../storage/domains/AiSubagentStore'
import { getAppRuntime } from '../app/AppRuntime'
import { hasChatSubmissionContent } from '../../../shared/chatContent'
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
import { backgroundTaskInput, formatBackgroundResult, formatBackgroundTermination } from './run/backgroundTaskMessages'
import { normalizeSelectedReferences } from './utils/runContext'
import { validateSelectedReferencesForRun } from '../sourceScope/validation'
import { deletePartnerRootDir } from '../assets/WorkspaceAssetService'
import type { AiFileChangeService } from './fileChanges/AiFileChangeService'
import type { PartnerCacheService } from '../assets/PartnerCacheService'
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
import type { RunModelTelemetry, TelemetryService, TelemetryFailureCode, TelemetryFailureStage } from '../telemetry/TelemetryService'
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
  AiRunHumanInteractionRequest,
  AiRunHumanInteractionResponse,
  PendingChatMessage,
  UserQuestion,
  JsonObject
} from '../../../shared/types'
import { projectAiConversationMessages } from '../../../shared/workbench/conversationProjection'
import { buildBrainUserMessageForInput } from './human/prompts/brain'
import { currentDomesticDesktopAccount } from '../officialApi/desktopAccount'
import { isManagedModelConfigId, resolveManagedRuntimeConfig } from '../officialApi/managedModel'
import { BackgroundTasks, type FileChangeOwner } from './run/BackgroundTasks'
import {
  isTaskReceipt,
  isUserAuthoredMessage,
  type BackgroundOutputRequest,
  type BackgroundTask,
  type BackgroundTaskRequest,
  type RunInputSource
} from '../../../shared/workbench/backgroundTasks'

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
  runId: string
  partnerId: string
  ownerRunId: string
  interactionId: string
  taskId: string
  toolCallId: string
  questions: UserQuestion[]
}

type ActiveRun = {
  fileChangeOwnerRunId?: string
  continuationMessages?: ChatMessage[]
  run: AiRunRecord
  managed?: ManagedRunBinding
  managedMessages: Map<string, ManagedRunBinding>
  telemetryModel?: RunModelTelemetry
  resolvedFreeTelemetryModel?: RunModelTelemetry
  contentNodes?: ChatMessageContentNode[]
  cancelled: boolean
  finalizing: boolean
  deferredFileReview?: boolean
  deleted: boolean
  abortController: AbortController
  eventQueue: Promise<void>
  projectionFlushTimer: ReturnType<typeof setTimeout> | null
  pendingUserMessageSubmissions: Set<Promise<void>>
}

export type ChatRunServiceDeps = {
  sideOwner?: (id: string) => string | undefined
  partnerStore: PartnerStore
  partnerCacheService?: PartnerCacheService
  subagentStore: AiSubagentStore
  chatMessageLogStore: ChatMessageLogStore
  aiRunStore: AiRunStore
  computerUse?: ComputerUseService
  isImageGenerationEnabled: () => Promise<boolean>
  documentsStore: DocumentsStore
  embeddingService: EmbeddingService
  llmStore: LlmConfigStore
  workspaceStore: WorkspaceStore
  workspaceIndexJobStore: WorkspaceIndexJobStore
  webSourceStore: WebSourceStore
  ensureEmbeddingReady: () => Promise<void>
  resolveDocumentCli?: () => Promise<string>
  renderWordPreview?: typeof import('../documentEngines/word/render').renderWord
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
  onExecutionActivityChange?: (running: boolean) => void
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
  private readonly backgroundTasks = new BackgroundTasks(snapshot => {
    this.reportExecutionActivity()
    const task = this.stopping && snapshot.status === 'cancelled'
      ? { ...snapshot, status: 'interrupted' as const }
      : snapshot
    const result = this.buildBackgroundResult(task)
    this.deps.aiRunStore.saveBackgroundTask(task, result)
    this.broadcastEvent({
      type: 'background_task_updated', runId: task.runId, task: this.backgroundTasks.withStream(task)
    })
    if (result) this.scheduleBackgroundDelivery(task.partnerId)
    if (task.finishedAt && task.kind !== 'terminal') this.finishBackgroundFiles(task)
    if (task.finishedAt) this.pruneBackgroundBinding(task.runId)
  }, ({ id, partnerId, runId, stream }) => {
    this.broadcastEvent({ type: 'background_task_stream', taskId: id, partnerId, runId, stream })
  }, owner => this.finishBackgroundFiles(owner))

  private readonly backgroundFinalizations = new Map<string, { partnerId: string; work: Promise<void> }>()
  private readonly deliveryTimers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly deliveryJobs = new Map<string, Promise<void>>()
  private readonly backgroundBindings = new Map<string, ManagedRunBinding>()
  private readonly observedManagedSessions = new WeakSet<AbortSignal>()
  private readonly backgroundDeliveries = new Set<string>()
  private readonly backgroundDeliveryChanged = new Set<string>()
  private readonly detachedRunQueues = new Map<string, Promise<void>>()
  private readonly deletingPartners = new Set<string>()

  public constructor(private readonly deps: ChatRunServiceDeps) {}

  public beginShutdown(): void {
    if (this.stopping) return
    this.stopping = true
    this.deliveryTimers.forEach(clearTimeout)
    this.deliveryTimers.clear()
    this.activeQuestions.clear()
    // Leave unfinished runs for failInterruptedRuns on the next launch.
    for (const entry of this.activeRuns.values()) entry.abortController.abort()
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

  private reportExecutionActivity(): void {
    if (!this.deps.onExecutionActivityChange) return
    // A question can be visible while the graph keeps working. Only a blocked run is idle.
    for (const runId of this.executions.keys()) {
      const entry = this.activeRuns.get(runId)
      if (entry && !entry.cancelled && entry.run.status === 'running') {
        this.deps.onExecutionActivityChange(true)
        return
      }
    }
    this.deps.onExecutionActivityChange(this.backgroundTasks.hasRunningTask())
  }

  public listBackgroundTasks(partnerId: string): BackgroundTask[] {
    return this.deps.aiRunStore.listBackgroundTasks(partnerId).map(task => this.backgroundTasks.withStream(task))
  }

  public async readBackgroundOutput(request: BackgroundOutputRequest) {
    const task = this.deps.aiRunStore.getBackgroundTask(request.partnerId, request.taskId)
    if (!task || task.kind !== 'terminal') throw new Error('找不到终端')
    return await this.backgroundTasks.readOutput(task, request.offset)
  }

  public async terminateBackgroundTask(request: BackgroundTaskRequest): Promise<boolean> {
    if (request.action === 'interrupt')
      return this.backgroundTasks.interrupt(request.partnerId, request.taskId)
    if (request.action !== undefined && request.action !== 'close') return false
    const task = await this.backgroundTasks.terminate(request.partnerId, request.taskId)
    if (!task || task.status !== 'cancelled') return false
    await this.queueBackgroundInput({
      kind: 'termination', runId: task.runId, taskId: task.id
    }, backgroundTaskInput(task, getAppRuntime().locale, formatBackgroundTermination), false)
    return true
  }

  public async disposeBackgroundTasks(): Promise<void> {
    this.beginShutdown()
    await this.deps.computerUse?.shutdown()
    await Promise.allSettled(this.deliveryJobs.values())
    await Promise.all([...this.activeRuns.values()].map(entry => this.stopRun(entry)))
    await this.backgroundTasks.terminateScope()
    await Promise.allSettled([
      ...this.executions.values(),
      ...[...this.backgroundFinalizations.values()].map(({ work }) => work),
      ...this.detachedRunQueues.values()
    ])
  }

  private pendingQuestions(partnerId: string) {
    return [...this.activeQuestions.values()].filter(question => question.partnerId === partnerId)
      .map(({ runId, interactionId, toolCallId, questions }) => ({
        runId, interaction: { kind: 'question' as const, interactionId, toolCallId, questions }
      }))
  }

  private finishBackgroundFiles(task: FileChangeOwner): void {
    if (!this.canFinalizeBackgroundFiles(task)) return
    const work = this.finalizeBackgroundFileChanges(task)
      .catch(error => console.error('[FILE-REVIEW-BACKGROUND]', error))
      .finally(() => {
        this.backgroundFinalizations.delete(task.ownerRunId)
        if (!this.stopping && !this.deletingPartners.has(task.partnerId)) {
          this.broadcastEvent({
            type: 'file_changes_finalized', partnerId: task.partnerId, runId: task.ownerRunId
          })
        }
      })
    this.backgroundFinalizations.set(task.ownerRunId, { partnerId: task.partnerId, work })
  }

  private canFinalizeBackgroundFiles(task: FileChangeOwner): boolean {
    return !this.deletingPartners.has(task.partnerId) &&
      !this.backgroundFinalizations.has(task.ownerRunId) &&
      !this.backgroundTasks.hasWork(task.partnerId, task.ownerRunId, false) &&
      ![...this.activeRuns.values()].some(entry =>
        (entry.fileChangeOwnerRunId || entry.run.id) === task.ownerRunId &&
        isActiveRunRecord(entry.run) && !entry.deferredFileReview)
  }

  private async finalizeBackgroundFileChanges(task: FileChangeOwner): Promise<void> {
    const records = await this.deps.aiFileChangeService.sessions.finalize(
      this.deps.sideOwner?.(task.partnerId) ?? task.partnerId,
      task.ownerRunId
    )
    if (!records.length) return
    await this.queueRunOperation(task.ownerRunId, async () => {
      const owner = await this.getMutableRun(task.ownerRunId)
      if (!owner || this.deletingPartners.has(task.partnerId)) return
      owner.artifacts = appendFileChangeArtifactsAndEmitEvents({
        existingArtifacts: owner.artifacts, records, runId: owner.id, taskId: owner.id,
        sendEvent: event => this.broadcastEvent({ ...event, partnerId: task.partnerId })
      })
      await this.deps.aiRunStore.saveRun(owner)
    })
  }

  private buildBackgroundResult(task: BackgroundTask): PendingChatMessage | undefined {
    if (this.stopping || this.deletingPartners.has(task.partnerId) || task.kind === 'terminal' ||
      (task.status !== 'completed' && task.status !== 'failed')) return
    const origin = this.deps.aiRunStore.readRun(task.runId)
    if (!origin || origin.status === 'cancelled' || [...this.activeRuns.values()].some(entry =>
      entry.cancelled && entry.run.partnerId === task.partnerId &&
      (entry.fileChangeOwnerRunId || entry.run.id) === task.ownerRunId)) return
    return this.createBackgroundInput(origin, {
      kind: task.kind, runId: task.runId, taskId: task.id
    }, backgroundTaskInput(task, getAppRuntime().locale, formatBackgroundResult))
  }

  private createBackgroundInput(origin: AiRunRecord, source: RunInputSource, text: Pick<PendingChatMessage, 'input' | 'displayInput'>): PendingChatMessage {
    return {
      id: `background-${source.kind}-${source.taskId}`, ...text, source,
      mainModel: origin.mainModel, preference: normalizeAiPreference(origin.preference),
      executionPermission: normalizeExecutionPermission(origin.executionPermission),
      selectedReferences: [], attachments: [], workspaceRoots: [], createdAt: Date.now()
    }
  }

  private async queueBackgroundInput(source: RunInputSource, text: Pick<PendingChatMessage, 'input' | 'displayInput'>, wake: boolean): Promise<void> {
    if (this.stopping) return
    const origin = await this.getMutableRun(source.runId)
    if (!origin || this.deletingPartners.has(origin.partnerId)) return
    if (source.kind !== 'termination' && (origin.status === 'cancelled' || this.activeRuns.get(origin.id)?.cancelled)) return
    const active = [...this.activeRuns.values()].some(entry => entry.run.partnerId === origin.partnerId && !entry.cancelled && isActiveRunRecord(entry.run))
    const input = this.createBackgroundInput(origin, source, text)
    if (await this.deps.aiRunStore.getRun(`context-${input.id}`) || await this.deps.aiRunStore.getRun(`queued-${input.id}`)) return
    this.deps.aiRunStore.stageBackgroundInput(origin.partnerId, input)
    if (wake || active) this.scheduleBackgroundDelivery(origin.partnerId)
    else await this.archiveBackgroundInputs(origin.partnerId, [input])
  }

  private async archiveBackgroundInputs(partnerId: string, entries: PendingChatMessage[]): Promise<void> {
    await this.appendContextOnlyMessages(entries, partnerId, true)
    for (const entry of entries) {
      const run = this.createContextOnlyRun(partnerId, entry)
      this.broadcastEvent({
        type: 'run_input_queued', runId: run.id,
        message: { ...this.projectQueuedMessage(run, entry), pending: false }
      })
      if (entry.source) this.pruneBackgroundBinding(entry.source.runId)
    }
  }

  private hasBackgroundInputAuthorization(input: PendingChatMessage): boolean {
    if (!input.source || input.source.kind === 'termination' ||
      !input.mainModel || !isManagedModelConfigId(input.mainModel.configId)) return true
    const binding = this.backgroundBindings.get(input.source.runId)
    return Boolean(binding && !binding.session.aborted)
  }

  private retainBackgroundBinding(runId: string, binding: ManagedRunBinding): void {
    this.backgroundBindings.set(runId, binding)
    const { session } = binding
    if (this.observedManagedSessions.has(session)) return
    this.observedManagedSessions.add(session)
    session.addEventListener('abort', () => {
      for (const [id, candidate] of this.backgroundBindings) {
        if (candidate.session !== session) continue
        this.backgroundBindings.delete(id)
        const run = this.deps.aiRunStore.readRun(id)
        if (!run) continue
        const ownerRunId = run.conversationRunId || id
        this.cancelQuestions(run.partnerId, ownerRunId)
        void this.backgroundTasks.terminateScope(run.partnerId, ownerRunId)
          .catch(error => console.error('[BACKGROUND-ACCOUNT]', error))
      }
    }, { once: true })
  }

  private pruneBackgroundBinding(runId: string): void {
    if (!this.activeRuns.has(runId) && !this.backgroundTasks.hasWorkFromRun(runId)) {
      this.deps.computerUse?.finish(runId)
    }
    if (!this.backgroundBindings.has(runId) || this.activeRuns.has(runId) ||
      this.backgroundTasks.hasWorkFromRun(runId) ||
      [...this.activeQuestions.values()].some(question => question.runId === runId)) return
    const origin = this.deps.aiRunStore.readRun(runId)
    if (origin && this.deps.aiRunStore.listBackgroundInputs(origin.partnerId)
      .some(({ input }) => input.source?.runId === runId)) return
    this.backgroundBindings.delete(runId)
  }

  private scheduleBackgroundDelivery(partnerId: string): void {
    if (this.stopping || this.deletingPartners.has(partnerId) || this.deliveryTimers.has(partnerId)) return
    if (!this.deps.aiRunStore.hasBackgroundInputs(partnerId)) return
    if (this.backgroundDeliveries.has(partnerId)) {
      this.backgroundDeliveryChanged.add(partnerId)
      return
    }
    this.deliveryTimers.set(partnerId, setTimeout(() => {
      this.deliveryTimers.delete(partnerId)
      const work = this.deliverBackgroundInputs(partnerId)
        .catch(error => console.error('[BACKGROUND-DELIVERY]', error))
        .finally(() => this.deliveryJobs.delete(partnerId))
      this.deliveryJobs.set(partnerId, work)
    }, 0))
  }

  private async deliverBackgroundInputs(partnerId: string): Promise<void> {
    if (this.stopping || this.deletingPartners.has(partnerId) || this.backgroundDeliveries.has(partnerId) || this.pendingPartnerSubmissions.has(partnerId)) return
    let entries = this.deps.aiRunStore.listBackgroundInputs(partnerId).map(({ input }) => input)
    if (entries.length === 0) return
    const active = [...this.activeRuns.values()].find(entry => entry.run.partnerId === partnerId && isActiveRunRecord(entry.run))
    this.backgroundDeliveries.add(partnerId)
    try {
      if (active) {
        await this.queueRunOperation(active.run.id, async () => {
          if (active.cancelled || active.deleted || active.finalizing || !isActiveRunRecord(active.run)) {
            if (!active.finalizing && !active.cancelled && !active.deleted) this.backgroundDeliveryChanged.add(partnerId)
            return
          }
          await this.attachBackgroundInputs(active)
        })
        return
      }
      this.pendingPartnerSubmissions.add(partnerId)
      try {
        const ready = entries.filter(message =>
          message.source?.kind !== 'termination' && this.hasBackgroundInputAuthorization(message))
        const archived = entries.filter(message => !ready.includes(message))
        if (archived.length) {
          await this.archiveBackgroundInputs(partnerId, archived)
          entries = ready
        }
        if (!entries.length || this.stopping || this.deletingPartners.has(partnerId)) return
        const last = entries.at(-1)!
        const managed = last.source && this.backgroundBindings.get(last.source.runId)
        if (!last.mainModel || (isManagedModelConfigId(last.mainModel.configId) && (!managed || managed.session.aborted))) {
          await this.appendContextOnlyMessages(entries, partnerId, true)
          return
        }
        const resumed = await this.createQueuedContinuation(null, 'completed', { partnerId, entries, managed })
        if (resumed && this.deps.autoStartRuns !== false) this.launchRun(resumed.run.id)
      } finally {
        this.pendingPartnerSubmissions.delete(partnerId)
      }
    } finally {
      this.backgroundDeliveries.delete(partnerId)
      if (this.backgroundDeliveryChanged.delete(partnerId)) this.scheduleBackgroundDelivery(partnerId)
      for (const entry of entries) if (entry.source) this.pruneBackgroundBinding(entry.source.runId)
    }
  }

  private async attachBackgroundInputs(active: ActiveRun): Promise<void> {
    if (this.stopping || active.cancelled || active.deleted) return
    const pending = active.run.pendingMessages || []
    const seen = new Set(pending.map(message => message.id))
    const candidates = this.deps.aiRunStore.listBackgroundInputs(active.run.partnerId)
      .map(({ input }) => input).filter(input => !seen.has(input.id))
    const archived = candidates.filter(input => !this.hasBackgroundInputAuthorization(input))
    if (archived.length) await this.archiveBackgroundInputs(active.run.partnerId, archived)
    if (active.cancelled || active.deleted) return
    const added = candidates.filter(input => !archived.includes(input))
      .map(input => ({
        ...input, mainModel: active.run.mainModel,
        processAnchor: this.resolveProcessAnchor(active.run, input.createdAt),
        preference: normalizeAiPreference(active.run.preference),
        executionPermission: normalizeExecutionPermission(active.run.executionPermission)
      }))
    if (!added.length) return
    active.run.pendingMessages = [...pending, ...added]
    if (active.managed) for (const message of added) active.managedMessages.set(message.id, active.managed)
    await this.deps.aiRunStore.saveRun(active.run)
    for (const message of added) this.broadcastEvent({
      type: 'run_input_queued', runId: active.run.id,
      message: this.projectQueuedMessage(active.run, message)
    })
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

  public isRemoteRun(runId: string, partnerId: string, session: AbortSignal): boolean {
    if (session.aborted) return false
    const active = this.activeRuns.get(runId)
    if (active) return active.run.partnerId === partnerId && active.managed?.session === session
    // A pending question may outlive the foreground execution that asked it.
    return this.backgroundBindings.get(runId)?.session === session &&
      [...this.activeQuestions.values()].some(q => q.runId === runId && q.partnerId === partnerId)
  }

  public hasActivePartnerRun(partnerId: string): boolean {
    const id = String(partnerId || '').trim()
    if (!id) return false
    return (
      this.pendingPartnerSubmissions.has(id) ||
      // A question can outlive the foreground run while its answer is pending.
      Array.from(this.activeQuestions.values()).some((question) => question.partnerId === id) ||
      Array.from(this.activeRuns.values()).some((entry) => entry.run.partnerId === id)
    )
  }

  // A write is durable before its review diff is materialized. Never publish that
  // intermediate record as a completed review, including during a handoff.
  public pendingFileChangeOwners(): Set<string> {
    const owners = this.backgroundTasks.fileChangeOwners()
    for (const id of this.backgroundFinalizations.keys()) owners.add(id)
    for (const entry of this.activeRuns.values()) {
      if (isActiveRunRecord(entry.run)) owners.add(entry.fileChangeOwnerRunId || entry.run.id)
    }
    return owners
  }

  public hasPartnerFilesInUse(partnerId: string): boolean {
    return this.hasActivePartnerRun(partnerId) || this.backgroundTasks.hasWork(partnerId) ||
      this.deliveryJobs.has(partnerId) ||
      [...this.backgroundFinalizations.values()].some(finalization => finalization.partnerId === partnerId)
  }

  private partnerClearBlockedMessage(partnerId: string): string {
    if (!this.hasPartnerFilesInUse(partnerId)) return ''
    if (this.hasActivePartnerRun(partnerId)) return '当前伙伴正在执行任务，请等待任务结束后再清空消息记录。'
    const { terminal, subagent } = this.backgroundTasks.activeTaskCounts(partnerId)
    if (terminal && subagent) {
      return `该伙伴还有 ${terminal} 个终端和 ${subagent} 个小伙伴的任务尚未结束，请先关闭终端并终止小伙伴后再清空消息记录。`
    }
    if (terminal) return `该伙伴还有 ${terminal} 个终端正在运行，请先关闭终端后再清空消息记录。`
    if (subagent) return `该伙伴还有 ${subagent} 个小伙伴的任务尚未结束，请先终止小伙伴后再清空消息记录。`
    return '当前伙伴仍在运行，不能清空消息记录'
  }

  public async failInterruptedRuns(): Promise<void> {
    this.deps.subagentStore.interruptActive()
    this.deps.aiRunStore.interruptBackgroundTasks()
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
    for (const { partnerId, input } of this.deps.aiRunStore.listBackgroundInputs()) {
      const transcript = await this.deps.chatMessageLogStore.listByRun(`queued-${input.id}`)
      if (transcript.some(({ entry }) => entry.kind === 'user' && entry.messageId === input.id))
        this.deps.aiRunStore.removeBackgroundInput(input.id)
      else await this.appendContextOnlyMessages([input], partnerId, true)
    }
  }

  private pendingApprovals(normalizedPartnerId: string) {
    return [...this.activeApprovals.values()].flatMap((queue) => {
      const visible = queue.find((item) => !item.abortSignal?.aborted)?.event
      return visible?.partnerId === normalizedPartnerId && !visible.internal ? [visible] : []
    })
  }

  public async getPartnerSnapshot(partnerId: string): Promise<PartnerSnapshotResponse> {
    const normalizedPartnerId = String(partnerId || '').trim()
    if (!normalizedPartnerId) return { messages: [], runs: [], activeRuns: [] }
    const messages = await this.loadProjectedPartnerMessages(normalizedPartnerId)
    const runs = await this.deps.aiRunStore.listRunsByPartner(normalizedPartnerId)
    const runSnapshots = await Promise.all(runs.map((run) => this.buildRunSnapshot(run)))
    const activeRuns = runSnapshots.filter((snapshot) => isActiveRunRecord(snapshot.run))
    return {
      messages,
      runs: runSnapshots,
      activeRuns,
      pendingApprovals: this.pendingApprovals(normalizedPartnerId),
      pendingQuestions: this.pendingQuestions(normalizedPartnerId)
    }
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
      pendingQuestions: this.pendingQuestions(normalizedPartnerId),
      pendingApprovals: this.pendingApprovals(normalizedPartnerId),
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
    const messages = await this.loadProjectedPartnerMessages(partnerId)
    const target = messages.findLast(isUserAuthoredMessage)
    const run = runs.find((item) => item.id === target?.runId)
    if (!target || target.id !== userMessageId || run?.userMessageId !== userMessageId) {
      return { success: false, messages, error: '只能编辑最新一条用户消息' }
    }

    // A receipt can own a continuation, but never the edit action. Only retract
    // continuations of this turn, leaving unrelated late deliveries intact.
    const receipts = new Set(messages.filter(isTaskReceipt).map((message) => message.id))
    const retract = new Set([run.id])
    const conversation = run.conversationRunId || run.id
    for (const candidate of [...runs].sort((a, b) => a.createdAt - b.createdAt)) {
      if (candidate.createdAt < run.createdAt || !receipts.has(candidate.userMessageId)) continue
      if (
        candidate.conversationRunId === conversation ||
        (candidate.originRunId && retract.has(candidate.originRunId))
      ) {
        retract.add(candidate.id)
      }
    }
    const assistantMessage = messages.find((message) => message.id === run.assistantMessageId)
    await this.deps.aiRunStore.deleteRunsByIds([...retract])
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

    this.deletingPartners.add(normalizedPartnerId)
    try {
      await this.deliveryJobs.get(normalizedPartnerId)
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
    }

    this.reportExecutionActivity()
    await this.backgroundTasks.terminateScope(normalizedPartnerId)
    await Promise.all([...this.backgroundFinalizations.values()]
      .filter(task => task.partnerId === normalizedPartnerId).map(task => task.work))
    for (const question of this.activeQuestions.values()) {
      if (question.partnerId === normalizedPartnerId) this.activeQuestions.delete(question.interactionId)
    }
    await Promise.allSettled(affectedRuns.map(([runId]) => this.executions.get(runId)))
    await Promise.all(affectedRuns.map(([, entry]) => entry.eventQueue.catch(() => {})))
    await terminalSessionManager.closeByChatSession(normalizedPartnerId)
    await this.deps.partnerStore.deletePartner(normalizedPartnerId)
    this.contextUsageSamples.delete(normalizedPartnerId)
    await this.deps.aiRunStore.deleteRunsByPartner(normalizedPartnerId)
    this.deps.aiRunStore.deleteBackgroundTasks(normalizedPartnerId)
    await deletePartnerRootDir(normalizedPartnerId)
    } finally {
      this.deletingPartners.delete(normalizedPartnerId)
    }
  }

  public async clearPartnerContext(
    partnerId: string,
    deleteFileChanges = false
  ): Promise<PartnerClearContextResponse> {
    const normalizedPartnerId = String(partnerId || '').trim()
    if (!normalizedPartnerId) return { success: false, error: 'partnerId is required' }
    const partner = await this.deps.partnerStore.getPartner(normalizedPartnerId)
    if (!partner) return { success: false, error: 'partner not found' }
    const blockedMessage = this.partnerClearBlockedMessage(normalizedPartnerId)
    if (blockedMessage) return { success: false, error: blockedMessage }
    const clear = async (): Promise<PartnerClearContextResponse> => {
      await this.deps.partnerCacheService?.clearPartnerFiles(normalizedPartnerId, deleteFileChanges)
      this.contextUsageSamples.delete(normalizedPartnerId)
      this.deps.subagentStore.deleteByPartner(normalizedPartnerId)
      await this.deps.chatMessageLogStore.deleteByPartner(normalizedPartnerId)
      await this.deps.aiRunStore.deleteRunsByPartner(normalizedPartnerId)
      this.deps.aiRunStore.deleteBackgroundTasks(normalizedPartnerId)
      await this.backgroundTasks.clearOutput(normalizedPartnerId)
      for (const question of this.activeQuestions.values()) {
        if (question.partnerId === normalizedPartnerId) this.activeQuestions.delete(question.interactionId)
      }
      return { success: true, clearedAt: Date.now() }
    }
    return this.deps.partnerCacheService
      ? await this.deps.partnerCacheService.withIdlePartner(normalizedPartnerId, clear)
      : await clear()
  }

  public async submit(payload: ChatSubmitRequest, source: 'desktop' | 'remote' = 'desktop'): Promise<ChatSubmitResponse> {
    if (this.stopping) return { success: false, error: '应用正在退出' }
    const partnerId = String(payload?.partnerId || '').trim()
    if (!Array.isArray(payload?.contentNodes))
      return { success: false, error: '请输入你的想法后再发送' }
    if (!partnerId) return { success: false, error: 'partnerId is required' }
    if (this.deps.partnerCacheService?.isCleaning(partnerId))
      return { success: false, error: '当前伙伴正在清理数据，请稍后再发送' }
    if (this.pendingPartnerSubmissions.has(partnerId) || this.deletingPartners.has(partnerId)) {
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
      if (source === 'remote' && (!managed || (activeRun && activeRun.managed?.session !== managed.session))) {
        return { success: false, error: '远程控制仅支持当前账号的馆长模型' }
      }
      const finishSubmission = activeRun && this.registerPendingUserMessageSubmission(activeRun)
      try {
        const message = await resolveUserContent(
          { ...payload, partnerId },
          {
            documents: this.deps.documentsStore,
            workspace: this.deps.workspaceStore,
            webSources: this.deps.webSourceStore
          }
        )
        if (
          !hasChatSubmissionContent(
            message.contentNodes,
            message.attachments,
            activeRun ? 'append' : 'start',
            message.quotes
          )
        ) {
          return { success: false, error: '请输入你的想法后再发送' }
        }
        return activeRun
          ? await this.enqueueMessage(activeRun, message, managed)
          : await this.submitAi(message, managed, source === 'remote')
      } finally {
        finishSubmission?.()
      }
    } finally {
      this.pendingPartnerSubmissions.delete(partnerId)
      if (managed) this.pendingManagedSubmissions.delete(managed)
      this.scheduleBackgroundDelivery(partnerId)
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
    // Only release ownership after pending submissions and continuations have
    // settled. A background task can finish while the handoff is being saved.
    entry.deferredFileReview = this.backgroundTasks.hasWork(
      entry.run.partnerId, entry.fileChangeOwnerRunId || runId, false
    )
    return !entry.deferredFileReview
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
      this.activeApprovals.get(run.id)?.some(approval => !approval.event.source)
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
      this.activeApprovals.get(run.id)?.some(approval => !approval.event.source)
    ) {
      return { success: false, error: '当前运行已结束或正在等待交互，请重新发送消息。' }
    }

    const previousCreatedAt =
      activeRun.run.pendingMessages?.at(-1)?.createdAt ?? activeRun.run.createdAt
    const createdAt = Math.max(Date.now(), previousCreatedAt + 1)
    const queued: PendingChatMessage = {
      id: uuidv4(),
      input: payload.input,
      processAnchor: this.resolveProcessAnchor(run, createdAt),
      preference: normalizeAiPreference(payload.preference),
      executionPermission: normalizeExecutionPermission(payload.executionPermission),
      mainModel,
      quotes: payload.quotes,
      contentNodes: payload.contentNodes,
      selectedReferences: normalizedReferences || [],
      attachments: payload.attachments,
      workspaceRoots: workspaces
        .map((workspace) => String(workspace.root_path || '').trim())
        .filter(Boolean),
      createdAt
    }
    activeRun.run.pendingMessages = [...(activeRun.run.pendingMessages || []), queued]
    if (managed) activeRun.managedMessages.set(queued.id, managed)
    activeRun.run.updatedAt = queued.createdAt
    await this.deps.aiRunStore.saveRun(activeRun.run)
    const userMessage: ChatMessage = {
      id: queued.id,
      partner_id: run.partnerId,
      runId: run.id,
      conversationRunId: run.conversationRunId || run.id,
      processAnchor: queued.processAnchor,
      role: 'user',
      content: queued.input,
      timestamp: queued.createdAt,
      quotes: queued.quotes,
      contentNodes: queued.contentNodes,
      selectedReferences: queued.selectedReferences,
      attachments: queued.attachments,
      pending: !managed?.session.aborted || undefined
    }
    const telemetry = this.deps.telemetryService
    telemetry?.track('message_submitted', { model: telemetry.captureRunModel(mainModel) },
      uuidv5(userMessage.id, '2276f522-56c1-47bf-9c66-9d7d20e4ad26'))
    return { success: true, queued: true, userMessage }
  }

  private resolveProcessAnchor(run: AiRunRecord, at: number): PendingChatMessage['processAnchor'] {
    return run.finalAnswer || (run.partialAnswerRole === 'answer' && run.partialAnswer)
      ? undefined
      : { runId: run.id, at }
  }

  private createContextOnlyRun(partnerId: string, message: PendingChatMessage): AiRunRecord {
    return {
      id: `context-${message.id}`,
      originRunId: message.source?.runId,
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
    displayOnly = false,
    conversationRunId?: string
  ): Promise<void> {
    for (const message of messages) {
      const run = this.createContextOnlyRun(partnerId, message)
      run.conversationRunId = conversationRunId
      await this.deps.aiRunStore.saveRun(run)
      const existingRecords = await this.deps.chatMessageLogStore.listByRun(run.id)
      if (
        existingRecords.some(
          (record) => record.entry.kind === 'user' && record.entry.messageId === message.id
        )
      ) {
        if (message.source) this.deps.aiRunStore.removeBackgroundInput(message.id)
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
            content: displayOnly
              ? ''
              : message.source
                ? message.input
                : buildBrainUserMessageForInput({
                    userInput: message.input,
                    quotes: message.quotes,
                    preference: message.preference,
                    referenceScope: buildReferenceScope({
                      contentNodes: message.contentNodes,
                      selectedReferences: message.selectedReferences,
                      attachments: message.attachments
                    }),
                    workspaceRoots: message.workspaceRoots,
                    runStartedAt: message.createdAt
                  }),
            input: message.displayInput ?? message.input,
            context: {
              selectedReferences: message.selectedReferences,
              attachments: message.attachments,
              quotes: message.quotes,
              contentNodes: message.contentNodes,
              source: message.source?.kind,
              sourceTaskId: message.source?.taskId,
              processAnchor: message.processAnchor,
              ...(displayOnly && { displayOnly: true })
            }
          }
        ]
      })
      if (message.source) this.deps.aiRunStore.removeBackgroundInput(message.id)
    }
  }

  private async createQueuedContinuation(
    previous: ActiveRun | null,
    terminalStatus: 'completed' | 'continued',
    idle?: { partnerId: string; entries: PendingChatMessage[]; managed?: ManagedRunBinding }
  ): Promise<ActiveRun | null> {
    const previousRun = previous?.run
    const partnerId = previousRun?.partnerId ?? idle?.partnerId
    if (!partnerId) return null
    const queued = idle?.entries ?? previousRun?.pendingMessages ?? []
    if (queued.length === 0) return null
    const timestampFloor = Date.now()
    const ordered = [...queued]
      .sort((left, right) => left.createdAt - right.createdAt)
      .map((message, index) => ({
        ...message,
        createdAt: Math.max(message.createdAt, timestampFloor + index + 1)
      }))
    const latest = ordered[ordered.length - 1]
    if (!latest) return null
    const settings = ordered.findLast(message => !message.source) ?? latest
    const mainModel = settings.mainModel
    if (!mainModel) return null
    const id = `queued-${latest.id}`
    const conversationRunId = previousRun && (previousRun.conversationRunId || previousRun.id)
    const continuationRun: AiRunRecord = {
      id,
      partnerId,
      conversationRunId,
      originRunId: latest.source?.runId,
      userMessageId: latest.id,
      assistantMessageId: uuidv4(),
      status: 'running',
      input: latest.input,
      selectedReferences: latest.selectedReferences,
      attachments: latest.attachments,
      modelName: mainModel.modelName,
      mainModel,
      preference: settings.preference,
      executionPermission: settings.executionPermission,
      partialAnswer: '',
      artifacts: [],
      createdAt: latest.createdAt,
      updatedAt: latest.createdAt
    }
    const child: ActiveRun = {
      fileChangeOwnerRunId: previous?.fileChangeOwnerRunId || previousRun?.id,
      run: continuationRun,
      continuationMessages: ordered.map(message => ({
        ...this.projectQueuedMessage(continuationRun, message), pending: false
      })),
      managed: previous?.managedMessages.get(settings.id) ?? idle?.managed,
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

    if (previous && previousRun) {
      previousRun.pendingMessages = []
      previous.managedMessages.clear()
      previousRun.status = terminalStatus
      previousRun.updatedAt = Date.now()
      previousRun.finishedAt = previousRun.updatedAt
      if (terminalStatus === 'continued') {
        previousRun.partialAnswer = ''
        previousRun.finalAnswer = undefined
      }
    }
    this.activeRuns.set(id, child)

    const writePriorMessages = this.appendContextOnlyMessages(
      ordered.slice(0, -1),
      partnerId, false, conversationRunId
    )
    const savePreviousRun = previousRun && this.deps.aiRunStore.saveRun(previousRun)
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
          input: latest.displayInput ?? latest.input,
          content: latest.source
            ? latest.input
            : buildBrainUserMessageForInput({
                userInput: latest.input,
                quotes: latest.quotes,
                preference: latest.preference,
                referenceScope: buildReferenceScope(latest),
                workspaceRoots: latest.workspaceRoots,
                runStartedAt: latest.createdAt
              }),
          context: {
            quotes: latest.quotes,
            contentNodes: latest.contentNodes,
            source: latest.source?.kind,
            sourceTaskId: latest.source?.taskId,
            processAnchor: latest.processAnchor,
            selectedReferences: latest.selectedReferences,
            attachments: latest.attachments
          }
        }
      ]
    })
    if (latest.source) this.deps.aiRunStore.removeBackgroundInput(latest.id)
    return child
  }

  private projectQueuedMessage(run: AiRunRecord, input: PendingChatMessage): ChatMessage {
    return {
      id: input.id, partner_id: run.partnerId,
      role: 'user', content: input.displayInput ?? input.input,
      inputSource: input.source?.kind, runId: run.id,
      inputTaskId: input.source?.taskId,
      processAnchor: input.processAnchor,
      conversationRunId: run.conversationRunId || run.id, timestamp: input.createdAt,
      contentNodes: input.contentNodes, selectedReferences: input.selectedReferences,
      quotes: input.quotes, attachments: input.attachments, pending: true
    }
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

  private telemetryRunId(runId: string): string {
    return uuidv5(runId, '9adc11eb-9f78-41b9-8213-94b994413e49')
  }

  private trackRunResult(run: AiRunRecord): void {
    const telemetry = this.deps.telemetryService
    if (!telemetry || this.telemetryFinishedRuns.has(run.id)) return
    if (run.status !== 'completed' && run.status !== 'failed' && run.status !== 'cancelled') return
    this.telemetryFinishedRuns.add(run.id)
    const eventId = uuidv5(run.id, '52c2e7d6-091d-4b7a-b148-015eeff1a92c')
    const entry = this.activeRuns.get(run.id)
    const selection = entry
      ? entry.telemetryModel
      : run.mainModel && telemetry.captureRunModel(run.mainModel)
    const model = entry?.resolvedFreeTelemetryModel ??
      (selection?.modelSource === 'free' ? { modelSource: 'free' as const } : selection)
    const attribution = { runId: this.telemetryRunId(run.id), ...(model && { model }) }
    if (run.status === 'failed') {
      const codes: TelemetryFailureCode[] = ['llm_request_failed', 'output_truncated', 'input_too_long', 'runtime_limit', 'internal_error', 'unexpected_error', 'process_interrupted']
      const failureCode = codes.includes(run.failureCode as TelemetryFailureCode) ? run.failureCode as TelemetryFailureCode : 'unexpected_error'
      const failureStage: TelemetryFailureStage = failureCode === 'process_interrupted'
        ? 'recovery'
        : ['llm_request_failed', 'output_truncated', 'input_too_long'].includes(failureCode) ? 'model' : 'runtime'
      telemetry.track('run_finished', { ...attribution, outcome: 'failed', failureCode, failureStage }, eventId)
    } else {
      telemetry.track('run_finished', { ...attribution, outcome: run.status }, eventId)
    }
  }

  public async cancelRun(runId: string): Promise<AiRunCancelResponse> {
    const normalizedRunId = String(runId || '').trim()
    let entry = this.activeRuns.get(normalizedRunId)
    if (!entry) {
      const question = [...this.activeQuestions.values()].find(item => item.runId === normalizedRunId)
      if (!question) return { success: false, error: '当前运行已结束' }
      entry = [...this.activeRuns.values()].find(candidate =>
        candidate.run.partnerId === question.partnerId &&
        candidate.fileChangeOwnerRunId === question.ownerRunId &&
        isActiveRunRecord(candidate.run))
      if (!entry) {
        this.cancelQuestions(question.partnerId, question.ownerRunId)
        await this.backgroundTasks.terminateScope(question.partnerId, question.ownerRunId)
        return { success: true }
      }
    }
    if (entry.finalizing) return { success: false, error: '当前运行已结束' }
    await this.stopRun(entry)
    return { success: true }
  }

  public hasManagedSessionWork(session: AbortSignal): boolean {
    // A child can still be awaiting approval after its parent has left activeRuns.
    for (const [runId, binding] of this.backgroundBindings) {
      if (binding.session !== session) continue
      if (this.backgroundTasks.hasWorkFromRun(runId)) return true
      for (const question of this.activeQuestions.values()) {
        if (question.runId === runId) return true
      }
    }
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
    this.reportExecutionActivity()
    entry.abortController.abort()
    const ownerRunId = entry.fileChangeOwnerRunId || runId
    this.cancelQuestions(entry.run.partnerId, ownerRunId)
    await Promise.all([
      this.backgroundTasks.terminateScope(entry.run.partnerId, ownerRunId),
      terminalSessionManager.stopByRun(runId), this.closeApprovalQueue(runId, '已取消')
    ])
    const pendingIds = new Set(entry.run.pendingMessages?.map(message => message.id))
    const archived = this.deps.aiRunStore.listBackgroundInputs(entry.run.partnerId).flatMap(({ input }) => {
      if (!input.source || pendingIds.has(input.id)) return []
      const origin = this.deps.aiRunStore.readRun(input.source.runId)
      return (origin?.conversationRunId || origin?.id) === ownerRunId ? [input] : []
    })
    await this.appendContextOnlyMessages(archived, entry.run.partnerId, true)
  }

  private cancelQuestions(partnerId: string, ownerRunId: string): void {
    for (const question of this.activeQuestions.values()) {
      if (question.partnerId !== partnerId || question.ownerRunId !== ownerRunId) continue
      this.activeQuestions.delete(question.interactionId)
      this.broadcastEvent({
        type: 'human_interaction_resolved', runId: question.runId, partnerId: question.partnerId,
        taskId: question.taskId, interactionId: question.interactionId, kind: 'question', result: {}, resolvedAt: Date.now()
      })
    }
  }

  public ownsInteraction(runId: string): boolean {
    return (
      this.activeApprovals.has(runId) ||
      [...this.activeQuestions.values()].some((q) => q.runId === runId)
    )
  }

  public listPartnersNeedingHelp(): string[] {
    return [...new Set([...this.activeQuestions.values()].map(question => question.partnerId))]
  }

  public async submitHumanInteraction(
    payload: AiRunHumanInteractionRequest
  ): Promise<AiRunHumanInteractionResponse> {
    const runId = String(payload?.runId || '').trim()
    const pending = this.activeQuestions.get(payload.interactionId)
    if (!pending) return { success: false, error: '当前运行没有待回答问题' }
    if (pending.runId !== runId) {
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
    const answerByQuestionId = new Map(answers.map(answer => [answer.questionId, answer]))
    const separator = getAppRuntime().locale === 'en' ? ', ' : '，'
    const text = pending.questions.flatMap(question => {
      const answer = answerByQuestionId.get(question.id)
      if (!answer) return []
      const choices = question.options?.filter(option => answer.selectedOptionIds.includes(option.id)).map(option => option.label) ?? []
      const reply = [...choices, answer.userText?.trim() ? answer.userText : undefined].filter(Boolean).join(separator)
      return [`${question.question}\n${reply}`]
    }).join('\n\n')
    this.activeQuestions.delete(pending.interactionId)
    try {
      await this.queueBackgroundInput({
        kind: 'question_reply', runId, taskId: pending.interactionId
      }, { input: text }, true)
      const result: JsonObject = { answers: answers.map(answer => ({
        questionId: answer.questionId, selectedOptionIds: answer.selectedOptionIds, userText: answer.userText ?? ''
      })) }
      await this.deps.chatMessageLogStore.appendBatch({
        runId, partnerId: pending.partnerId, entries: [{
          kind: 'annotation', eventType: 'human_interaction_resolved',
          payload: { interactionId: pending.interactionId, kind: 'question', result }
        }]
      })
      this.broadcastEvent({
        type: 'human_interaction_resolved', runId, partnerId: pending.partnerId, taskId: pending.taskId,
        interactionId: pending.interactionId, kind: 'question', result, resolvedAt: Date.now()
      })
    } catch (error) {
      this.activeQuestions.set(pending.interactionId, pending)
      return { success: false, error: error instanceof Error ? error.message : String(error) }
    }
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
      for (const decision of decisions) {
        const consent = pending.event.items.find((item) => item.itemId === decision.itemId)?.computerUse
        if (decision.message !== undefined && typeof decision.message !== 'string')
          return { success: false, error: 'invalid approval message' }
        if (consent && decision.action !== 'guide' && decision.message?.trim())
          return { success: false, error: 'invalid consent' }
        if (
          decision.remember !== undefined &&
          (decision.remember !== true ||
            decision.action !== 'approve' ||
            consent?.kind !== 'application' ||
            !consent.canRemember)
        )
          return { success: false, error: 'invalid consent scope' }
      }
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
        ...(decision.remember ? { remember: true as const } : {}),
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
          nextApproval: next?.event,
          status: this.approvalStatus(run, queue.filter(item => item !== pending))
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
        partnerId: run.partnerId,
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
    managed?: ManagedRunBinding,
    remote = false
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
    const { attachments } = payload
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
      runId, conversationRunId: runId,
      role: 'user',
      content: payload.input,
      timestamp: createdAt,
      quotes: payload.quotes,
      contentNodes: payload.contentNodes,
      selectedReferences: normalizedReferences,
      attachments,
      error: false
    }
    const assistantMessage: ChatMessage = {
      id: uuidv4(),
      partner_id: payload.partnerId,
      runId, conversationRunId: runId,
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
            quotes: payload.quotes,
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
            quotes: payload.quotes,
            contentNodes: payload.contentNodes,
            selectedReferences: normalizedReferences || [],
            attachments
          }
        }
      ]
    })

    const activeRun: ActiveRun = {
      run,
      continuationMessages: remote ? [userMessage] : undefined,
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
    this.deps.telemetryService?.track('message_submitted', {
      runId: this.telemetryRunId(runId), model: activeRun.telemetryModel
    }, uuidv5(userMessage.id, '2276f522-56c1-47bf-9c66-9d7d20e4ad26'))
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
      .finally(() => {
        this.executions.delete(runId)
        this.reportExecutionActivity()
      })
    this.executions.set(runId, execution)
    this.reportExecutionActivity()
  }

  private async startAiRun(runId: string): Promise<void> {
    const entry = this.activeRuns.get(runId)
    if (!entry) return
    const { run } = entry
    if (entry.managed) this.retainBackgroundBinding(runId, entry.managed)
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
      conversationRunId: run.conversationRunId,
      assistantMessageId: run.assistantMessageId,
      continuationMessages: entry.continuationMessages,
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
      const execute = () =>
        AiRunService.getInstance().run(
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
            sideOwnerId: this.deps.sideOwner?.(run.partnerId),
            modelConfig: entry.managed?.modelConfig,
            onFreeModelResolved: (identity) => {
              if (!run.mainModel) return
              entry.resolvedFreeTelemetryModel = this.deps.telemetryService?.captureRunModel(
                run.mainModel,
                identity
              )
            },
            releaseRun: (executionRunId) => this.deps.runResourceManager.releaseRun(executionRunId),
            backgroundTasks: this.backgroundTasks,
            llmStore: this.deps.llmStore,
            partnerStore: this.deps.partnerStore,
            chatMessageLogStore: this.deps.chatMessageLogStore,
            subagentStore: this.deps.subagentStore,
            computerUse: this.deps.computerUse?.scope(runId),
            isImageGenerationEnabled: this.deps.isImageGenerationEnabled,
            documentsStore: this.deps.documentsStore,
            embeddingService: this.deps.embeddingService,
            ensureEmbeddingReady: this.deps.ensureEmbeddingReady,
            hasRunningKnowledgeIndexJob: async () =>
              await this.deps.workspaceIndexJobStore.hasRunningPrepareJob(),
            resolveDocumentCli: this.deps.resolveDocumentCli,
            renderWordPreview: this.deps.renderWordPreview,
            aiFileChangeService: this.deps.aiFileChangeService,
            isCancelled: () => this.stopping || Boolean(this.activeRuns.get(runId)?.cancelled),
            isShuttingDown: () => this.stopping,
            prepareFileChangeFinalization: (allowContinuation) =>
              this.prepareFileChangeFinalization(runId, allowContinuation),
            hasPendingUserMessages: () => this.hasPendingContinuation(entry),
            waitForPendingUserMessageSubmissions: async () => {
              await this.waitForPendingUserMessageSubmissions(runId)
              if (this.deps.aiRunStore.hasBackgroundInputs(run.partnerId))
                await this.queueRunOperation(runId, () => this.attachBackgroundInputs(entry))
            },
            abortSignal: this.activeRuns.get(runId)?.abortController.signal,
            sendEvent,
            recordLlmIo: this.deps.recordLlmIo,
            recordContextBudget: (snapshot) => {
              if (
                entry.deleted ||
                this.activeRuns.get(runId) !== entry ||
                (entry.cancelled && snapshot.basis !== 'post_compaction')
              )
                return
              this.contextUsageSamples.set(
                run.partnerId,
                selectContextUsageSample(this.contextUsageSamples.get(run.partnerId), {
                  model: run.mainModel ?? null,
                  snapshot
                })
              )
            },
            llmDriver: this.deps.llmDriver,
            requestApprovalBatch: async (request) =>
              await this.requestApprovalBatch(runId, request),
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
      await this.closeApprovalQueue(runId, 'run closed', true)
      if (this.stopping) await this.flushInterruptedRun(entry)
      else await this.flushRunEvents(runId)
      this.clearProjectionFlush(runId)
      this.activeRuns.delete(runId)
      this.pruneBackgroundBinding(runId)
      this.scheduleBackgroundDelivery(run.partnerId)
    }
  }

  private applyApprovalSnapshot(run: AiRunRecord, saved: AiRunRecord): void {
    run.status = saved.status
    this.reportExecutionActivity()
    run.pendingApproval = saved.pendingApproval
    run.pendingInteraction = saved.pendingInteraction
    run.updatedAt = saved.updatedAt
  }

  private removeApproval(runId: string, pending: ActiveApproval): void {
    const queue = (this.activeApprovals.get(runId) || []).filter((item) => item !== pending)
    if (queue.length) this.activeApprovals.set(runId, queue)
    else this.activeApprovals.delete(runId)
  }

  private approvalStatus(run: AiRunRecord, queue: ActiveApproval[]): AiRunRecord['status'] {
    if (run.status !== 'running' && run.status !== 'waiting_approval') return run.status
    return queue.some(item => !item.event.source && !item.abortSignal?.aborted)
      ? 'waiting_approval'
      : 'running'
  }

  private async advanceApprovalQueue(runId: string): Promise<void> {
    await this.queueRunOperation(runId, async () => {
      const run = await this.getMutableRun(runId)
      if (!run || this.activeRuns.get(runId)?.cancelled || run.pendingApproval) return
      const queue = (this.activeApprovals.get(runId) || []).filter(item => !item.abortSignal?.aborted)
      const next = queue[0]
      if (!next) return
      const saved = await this.deps.aiRunStore.saveApprovalTransition({
        runId, pendingApproval: next.event, status: this.approvalStatus(run, queue), entries: []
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
            status: this.approvalStatus(run, queue.filter(item => item !== pending)),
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
            partnerId: run?.partnerId,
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

  private async closeApprovalQueue(runId: string, reason: string, foregroundOnly = false): Promise<void> {
    const queue = [...(this.activeApprovals.get(runId) || [])]
    const results = await Promise.allSettled(
      queue.filter(pending => !foregroundOnly || !pending.event.source)
        .map(pending => this.cancelApproval(runId, pending, reason, foregroundOnly))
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
    const detached = Boolean(request.source && request.abortSignal)
    const canRequest = (): boolean =>
      !this.stopping && !signal?.aborted && !entry?.cancelled && !entry?.deleted &&
      (detached || Boolean(entry && !entry.finalizing))
    if (!canRequest()) return { accepted: false, error: '当前运行已结束' }
    const run = await this.getMutableRun(runId)
    // The executor can stop during the lookup, before even an automatic approval.
    if (!run || !canRequest()) return { accepted: false, error: '当前运行已结束' }
    if (run.executionPermission === 'full_access' && !request.items.some((item) => item.computerUse)) {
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
      partnerId: run.partnerId,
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
        const visible = !current.pendingApproval
        const saved = await this.deps.aiRunStore.saveApprovalTransition({
          runId,
          pendingApproval: visible ? event : undefined,
          status: this.approvalStatus(current, this.activeApprovals.get(runId) || []),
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
  ): Promise<{ accepted: true } | { accepted: false; error: string }> {
    const active = this.activeRuns.get(runId)
    if (this.stopping || !active || active.cancelled || active.deleted) return { accepted: false, error: '当前运行已结束' }
    const { partnerId } = active.run
    const { interactionId, toolCallId, questions } = request
    this.activeQuestions.set(interactionId, {
      runId, partnerId, ownerRunId: active.fileChangeOwnerRunId || runId,
      taskId: request.taskId, interactionId, toolCallId, questions
    })
    this.broadcastEvent({
      type: 'human_interaction_required', runId, partnerId, taskId: request.taskId,
      interactionId, interaction: { kind: 'question', interactionId, toolCallId, questions },
      createdAt: Date.now(), stage: request.stage
    })
    void Promise.resolve().then(() => this.deps.onQuestionRequired?.(active.run, interactionId))
      .catch(error => console.error('[CHAT-RUN] question notification failed:', error))
    return { accepted: true }
  }

  private queueRunOperation<T>(runId: string, operation: () => Promise<T>): Promise<T> {
    const entry = this.activeRuns.get(runId)
    const next = (entry?.eventQueue || this.detachedRunQueues.get(runId) || Promise.resolve()).catch(() => {}).then(operation)
    if (entry)
      entry.eventQueue = next.then(
        () => {},
        (error) => {
          console.error('[CHAT-RUN] event queue failed:', error)
        }
      )
    else {
      const tail = next.then(() => {}, () => {})
      this.detachedRunQueues.set(runId, tail)
      void tail.then(() => {
        if (this.detachedRunQueues.get(runId) === tail) this.detachedRunQueues.delete(runId)
      })
    }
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
      this.reportExecutionActivity()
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
      projectedEvent.conversationRunId = run.conversationRunId || run.id
      if (projectedEvent.type === 'run_completed' && continuation) {
        projectedEvent.continuationRunId = continuation.run.id
      }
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
    if (event.type === 'background_task_stream' || event.type === 'llm_request_state') return
    const entry = this.activeRuns.get(runId)
    const previousStatus = run.status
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
      if (!run.pendingApproval?.source) {
        run.pendingApproval = undefined
        run.pendingInteraction = undefined
      }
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
    if (previousStatus !== run.status) this.reportExecutionActivity()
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
    if (this.deps.sideOwner) {
      const sideChatId = event.partnerId ?? this.activeRuns.get(event.runId)?.run.partnerId
      if (!sideChatId || !this.deps.sideOwner(sideChatId)) return
      event = { ...event, sideChatId }
    }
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
