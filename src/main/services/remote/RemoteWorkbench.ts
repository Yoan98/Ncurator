import { getAssistantToolItemCopy, getToolDisplayStatus } from '../../../shared/assistantToolCopy'
import { resolveRuntimeToolName } from '../../../shared/runtimeCapabilities'
import { createHash } from 'node:crypto'
import {
  isManagedModelConfigId,
  managedModelConfigId,
  type ManagedModel
} from '../../../shared/managedModels'
import type {
  AiApprovalBatchDecision,
  AskUserQuestionAnswer,
  ChatMessageLogRecord,
  IpcJsonObject,
  PartnerUiStateV1
} from '../../../shared/types'
import {
  normalizeSelectionEffort,
  rememberModelEffort,
  selectWithRememberedEffort
} from '../../../shared/workbenchModelSelection'
import {
  filterVisibleFileChangeRecords,
  groupConversationChanges
} from '../../../shared/fileChangeVisibility'
import type { ProcessSnapshot, RemoteStep, RemoteSelection } from '../../../shared/remoteControl'
import type { ChatRunService } from '../ai/ChatRunService'
import { getAiContextUsage } from '../ai/contextUsage'
import { readManagedModels, type DesktopAccount } from '../officialApi/desktopAccount'
import type { StorageService } from '../storage/StorageService'
import { createEmptyPartnerUiState } from '../storage/domains/WorkbenchUiStore'
import {
  PARTNER_AVATAR_COLORS,
  PARTNER_AVATAR_SHAPES,
  type PartnerCreateRequest,
  type PartnerCreateResponse
} from '../../../shared/types'
import { type Input, RemoteFiles } from './RemoteFiles'

function describeTool(name: string, input: IpcJsonObject | undefined, ok?: boolean) {
  const state = getToolDisplayStatus(
    input,
    ok === undefined ? 'running' : ok ? 'completed' : 'failed'
  )
  const copy = getAssistantToolItemCopy(resolveRuntimeToolName(name) ?? 'unnamed', state, input)
  const detail = copy.detail
    .map((part) => part.text)
    .join('')
    .trim()
    .slice(0, 1200)
  return {
    title: copy.headerShort,
    state,
    detail: detail && detail !== copy.headerShort ? detail : undefined
  }
}

function steps(records: ChatMessageLogRecord[]) {
  const inputs = new Map<string, IpcJsonObject>()
  const result: RemoteStep[] = []
  for (const { id, entry } of records) {
    if (entry.kind === 'assistant') {
      for (const call of entry.toolCalls) {
        inputs.set(call.id, call.args)
        result.push({ id: call.id, ...describeTool(call.name, call.args) })
      }
    } else if (entry.kind === 'tool') {
      const item = result.find((row) => row.id === entry.toolCallId)
      const display = describeTool(
        entry.toolName,
        entry.displayInput ?? inputs.get(entry.toolCallId),
        entry.ok
      )
      if (item) Object.assign(item, display)
      else result.push({ id, ...display })
    } else if (entry.kind === 'annotation') {
      if (entry.eventType === 'plan_updated') {
        for (let i = result.length - 1; i >= 0; i--)
          if (result[i].id.startsWith('plan:')) result.splice(i, 1)
        entry.payload.plan.forEach((item, index) =>
          result.push({ id: 'plan:' + index, title: item.title, state: item.status })
        )
      }
    }
  }
  return result
}

function selection(partnerId: string, state: PartnerUiStateV1): RemoteSelection {
  const { modelSelection, aiPreference, executionPermission } = state.composer
  return { partnerId, modelSelection, aiPreference, executionPermission }
}
function managed(state: PartnerUiStateV1) {
  const model = state.composer.modelSelection.mainModel
  return model && isManagedModelConfigId(model.configId) ? model : null
}
function answers(value: unknown): AskUserQuestionAnswer[] {
  if (!Array.isArray(value)) throw new Error('invalid')
  return value.map(({ questionId, selectedOptionIds, userText }) => {
    if (
      typeof questionId !== 'string' ||
      !Array.isArray(selectedOptionIds) ||
      selectedOptionIds.some((id) => typeof id !== 'string') ||
      (userText !== undefined && typeof userText !== 'string')
    )
      throw new Error('invalid')
    return { questionId, selectedOptionIds, userText }
  })
}
function decisions(value: unknown): AiApprovalBatchDecision[] {
  if (!Array.isArray(value)) throw new Error('invalid')
  return value.map(({ itemId, action, message }) => {
    if (
      typeof itemId !== 'string' ||
      (action !== 'approve' && action !== 'reject' && action !== 'guide') ||
      (message !== undefined && typeof message !== 'string')
    )
      throw new Error('invalid')
    return { itemId, action, message }
  })
}

export class RemoteWorkbench {
  private readonly sent = new Set<string>()
  private readonly sending = new Map<string, Promise<{ ok: boolean } | { error: string }>>()
  constructor(
    private storage: StorageService,
    private runs: ChatRunService,
    readonly files: RemoteFiles,
    private changed: (selection: RemoteSelection) => void,
    private createPartner: (payload: PartnerCreateRequest) => Promise<PartnerCreateResponse>,
    private project: (snapshot: ProcessSnapshot) => Promise<RemoteStep[] | null>,
    private onViewed: () => void
  ) {}

  private async process(partner: string, { run, messageLogRecords = [] }: ProcessSnapshot) {
    const { id, assistantMessageId, status, pendingApproval, partialAnswerRole, partialAnswer } =
      run
    const rows = await this.project({
      run: { id, assistantMessageId, status, pendingApproval, partialAnswerRole, partialAnswer },
      messageLogRecords
    })
    const projected = rows ?? steps(messageLogRecords)
    const reads = await this.files.processFiles(partner, id, assistantMessageId, messageLogRecords)
    return projected.map((step) => {
      if (!step.rows) return { ...step, files: reads.get(step.id) }
      return { ...step, rows: step.rows.map((row) => ({ ...row, files: reads.get(row.id) })) }
    })
  }

  private async snapshot(input: Input, session: AbortSignal) {
    const store = this.storage
    const partners = await store.partner.listPartners()
    const busy = new Set(
      await store.aiRun.listPartnerIdsByRunStatuses([
        'running',
        'waiting_human',
        'waiting_approval'
      ])
    )
    const help = new Set(this.runs.listPartnersNeedingHelp())
    const unread = await store.partner.latestUnreadRuns()
    const list = partners.map((p) => ({
      id: p.id,
      name: p.name,
      shape: p.avatar_shape,
      color: p.avatar_color,
      running: busy.has(p.id),
      waiting: help.has(p.id),
      unreadRun: unread.get(p.id)
    }))
    const id = partners.find((p) => p.id === input.partner)?.id ?? partners[0]?.id
    if (!id)
      return {
        canCreatePartner: true,
        partners: list,
        messages: [],
        active: [],
        questions: [],
        approvals: []
      }
    const before = typeof input.before === 'number' ? input.before : undefined
    const page = await this.runs.openPartner({ partnerId: id, limit: 26, beforeTimestamp: before })
    const state = (await store.workbenchUi.getPartnerState(id)) ?? createEmptyPartnerUiState()
    const active = await Promise.all(
      page.activeRuns.map(async ({ run, messageLogRecords = [] }) => {
        const plan = messageLogRecords.findLast(
          ({ entry }) =>
            entry.kind === 'annotation' &&
            (entry.eventType === 'plan_updated' || entry.eventType === 'finalizing_started')
        )?.entry
        return {
          id: run.id,
          group: run.conversationRunId || run.id,
          message: run.assistantMessageId,
          at: run.createdAt,
          controlled: this.runs.isRemoteRun(run.id, id, session),
          status: run.status,
          text: run.partialAnswerRole === 'thought' ? '' : run.partialAnswer,
          plan:
            plan?.kind === 'annotation' && plan.eventType === 'plan_updated'
              ? plan.payload.plan
              : [],
          steps: await this.process(id, { run, messageLogRecords })
        }
      })
    )
    const userPaths = page.messages.flatMap((m) => m.attachments?.map((a) => a.path) ?? [])
    const seen = this.runs.pendingFileChangeOwners()
    for (const run of active) seen.add(run.group)
    const messages: {
      id: string
      role: string
      at: number
      text: string
      error?: boolean
      pending?: boolean
      group?: string
      durationMs?: number
      files: Awaited<ReturnType<RemoteFiles['describe']>>
      run?: string
    }[] = []
    let more = page.hasMoreBefore
    let size = 0
    for (const msg of page.messages.slice().reverse()) {
      const group = msg.conversationRunId || msg.runId
      const completed = group && msg.role === 'assistant' && !seen.has(group)
      if (group && completed) seen.add(group)
      const records =
        group && completed
          ? (await store.aiFileChange.listRecords({ partnerId: id, runId: group })).items
          : []
      const changes =
        group && records.length
          ? groupConversationChanges(filterVisibleFileChangeRecords(records, userPaths)).get(group)
          : undefined
      const receipt =
        msg.inputSource === 'subagent' || msg.inputSource === 'termination'
          ? msg.inputSource
          : undefined
      const files = receipt ? [] : await this.files.describe(msg, changes)
      const row = {
        id: msg.id,
        role: msg.role,
        at: msg.timestamp,
        anchor: msg.role === 'user' ? msg.processAnchor : undefined,
        receipt,
        group,
        text: receipt ? '' : msg.content || '',
        error: msg.error,
        pending: msg.pending,
        durationMs: msg.runDurationMs,
        files,
        run: msg.runId
      }
      size += Buffer.byteLength(JSON.stringify(row))
      if (size > 520_000 && messages.length) {
        more = true
        break
      }
      messages.unshift(row)
    }
    const { aiPreference, executionPermission } = state.composer
    const history = createHash('sha256').update(JSON.stringify(messages)).digest('base64url')
    const out = {
      canCreatePartner: true,
      partner: id,
      partners: list,
      history,
      more,
      active,
      model: managed(state),
      aiPreference,
      executionPermission,
      approvals: page.pendingApprovals ?? [],
      questions: (page.pendingQuestions ?? []).map((question) => ({
        ...question,
        controlled: this.runs.isRemoteRun(question.runId, id, session)
      }))
    }
    const revision = createHash('sha256').update(JSON.stringify(out)).digest('base64url')
    if (revision === input.revision) return { unchanged: true, revision }
    // The directory preview is needed on entry, never for polling or older pages.
    const latest =
      !input.revision && before === undefined ? await store.aiRun.listLatestUserInputs() : undefined
    const recent =
      latest &&
      Object.fromEntries(
        partners.map((p) => [p.id, latest.get(p.id) ?? { preview: null, createdAt: p.created_at }])
      )
    return { ...out, revision, recent, ...(history !== input.history && { messages }) }
  }

  async handle(account: DesktopAccount, peer: string, input: Input, valid: () => boolean) {
    const { op, partner, run } = input
    const session = account.getSessionSignal()
    if (op === 'createPartner') {
      const shape = PARTNER_AVATAR_SHAPES.find((s) => s === input.shape)
      const color = PARTNER_AVATAR_COLORS.find((c) => c === input.color)
      const name = typeof input.name === 'string' ? input.name.trim() : ''
      if (!shape || !color || !name || name.length > 80) return { error: '请检查伙伴名称和形象' }
      if (!valid()) throw new Error('unpaired')
      const result = await this.createPartner({
        name,
        avatar_shape: shape,
        avatar_color: color,
        skillNames: []
      })
      if (result.success && result.partner) return { id: result.partner.id }
      return {
        error: result.error?.includes('名称已存在')
          ? '伙伴名称已存在，请换一个名称'
          : '无法创建伙伴'
      }
    }
    if (op === 'snapshot') return this.snapshot(input, session)
    if (op === 'read' || op === 'stat')
      return this.files.read(
        input,
        async (id, runId) =>
          !!(await this.storage.partner.getPartner(id)) &&
          !!runId &&
          (await this.storage.aiRun.getRun(runId))?.partnerId === id
      )
    if (typeof partner !== 'string' || !(await this.storage.partner.getPartner(partner)))
      return { error: '伙伴不存在' }
    if (op === 'viewed') {
      const result = typeof run === 'string' && (await this.storage.aiRun.getRun(run))
      if (
        !result ||
        result.partnerId !== partner ||
        result.status !== 'completed' ||
        !result.finishedAt
      )
        return { error: '任务结果不存在' }
      if (!valid()) throw new Error('unpaired')
      // A delayed acknowledgement must not clear a newer completion.
      await this.storage.partner.markPartnerViewed(partner, result.finishedAt)
      this.onViewed()
      return { ok: true }
    }
    if (op === 'models' || op === 'configure' || op === 'send') {
      const catalog = await readManagedModels(account, op === 'models')
      if (catalog.status !== 'ready') return { error: '无法获取CubeBun模型' }
      if (op === 'models') {
        const memory = (await this.storage.workbenchUi.getPartnerState(partner))?.composer
          .modelSelection.effortMemory
        return {
          models: catalog.models.map(({ id, label, iconUrl, effort }) => ({
            id,
            label,
            iconUrl,
            effort,
            selected: selectWithRememberedEffort(
              { configId: managedModelConfigId(id), modelName: label },
              memory
            ).effort
          }))
        }
      }
      const state =
        (await this.storage.workbenchUi.getPartnerState(partner)) ?? createEmptyPartnerUiState()
      if (!valid()) throw new Error('unpaired')
      if (op === 'configure') return this.configure(partner, state, catalog.models, input)
      const model = managed(state)
      if (
        !model ||
        !catalog.models.some((m) => managedModelConfigId(m.id) === model.configId) ||
        model.configId !== input.model ||
        model.effort !== input.effort ||
        input.permission !== state.composer.executionPermission
      )
        return { error: '电脑配置已更改，请重新确认' }
      const { text, tokens, nonce } = input
      if (
        typeof text !== 'string' ||
        !Array.isArray(tokens) ||
        tokens.some((t) => typeof t !== 'string') ||
        tokens.length > 16 ||
        typeof nonce !== 'string' ||
        !/^[\da-f-]{36}$/.test(nonce)
      )
        throw new Error('invalid')
      const key = peer + ':' + partner + ':' + nonce
      if (this.sent.has(key)) return { ok: true }
      const pending = this.sending.get(key)
      if (pending) return pending
      const submit = async () => {
        const uploads = await this.files.prepare(peer, partner, tokens)
        let consumed = false
        try {
          if (!valid()) throw new Error('unpaired')
          const result = await this.runs.submit(
            {
              partnerId: partner,
              mainModel: model,
              preference: state.composer.aiPreference,
              executionPermission: state.composer.executionPermission,
              contentNodes: [{ kind: 'text', text }],
              attachments: uploads.items
            },
            'remote'
          )
          if (!result.success) return { error: result.error || '发送失败' }
          consumed = true
        } finally {
          uploads.release(consumed)
        }
        this.sent.add(key)
        if (this.sent.size > 2048) this.sent.delete(this.sent.keys().next().value!)
        return { ok: true }
      }
      const submitting = submit().finally(() => this.sending.delete(key))
      this.sending.set(key, submitting)
      return submitting
    }
    if (!valid()) throw new Error('unpaired')
    if (op === 'upload') {
      const state = await this.storage.workbenchUi.getPartnerState(partner)
      if (!state || !managed(state) || !valid()) return { error: '请先选择CubeBun模型' }
      return this.files.upload(peer, partner, input)
    }
    if (op === 'context') {
      const usage = await getAiContextUsage({
        partnerId: partner,
        chatMessageLogStore: this.storage.chatMessageLog,
        workbenchUiStore: this.storage.workbenchUi,
        sample: this.runs.getContextUsageSample(partner)
      })
      return { ratio: usage.ratio }
    }
    if (typeof run !== 'string') throw new Error('invalid')
    if (op === 'steps') {
      const record = await this.storage.aiRun.getRun(run)
      if (record?.partnerId !== partner) throw new Error('invalid')
      return {
        steps: await this.process(partner, {
          run: record,
          messageLogRecords: await this.storage.chatMessageLog.listByRun(run)
        })
      }
    }
    if (!this.runs.isRemoteRun(run, partner, session)) return { error: '请在电脑上处理此任务' }
    if (op === 'stop') return this.runs.cancelRun(run)
    if (op === 'answer' && typeof input.interaction === 'string')
      return this.runs.submitHumanInteraction({
        runId: run,
        interactionId: input.interaction,
        answers: { answers: answers(input.answers) }
      })
    if (op === 'decide' && typeof input.batch === 'string')
      return this.runs.decideApprovalBatch({
        runId: run,
        batchId: input.batch,
        decisions: decisions(input.decisions)
      })
    throw new Error('invalid')
  }

  private async configure(
    partner: string,
    state: PartnerUiStateV1,
    models: ManagedModel[],
    input: Input
  ) {
    const { model, effort, preference, permission } = input
    const current = managed(state)
    if (model !== undefined) {
      const entry = models.find((m) => m.id === model)
      if (!entry || (!current && input.confirm !== true)) return { error: '请确认使用CubeBun余额' }
      const configId = managedModelConfigId(entry.id)
      const memory = state.composer.modelSelection.effortMemory
      const selected = selectWithRememberedEffort({ configId, modelName: entry.label }, memory)
      if (typeof effort === 'string' && !entry.effort?.options.some((opt) => opt.value === effort))
        throw new Error('invalid')
      const mainModel = normalizeSelectionEffort(
        { ...selected, effort: typeof effort === 'string' ? effort : selected.effort },
        entry.effort
      )!
      state.composer.modelSelection = mainModel.effort
        ? rememberModelEffort(mainModel, mainModel.effort, memory)
        : { mainModel, effortMemory: memory }
    } else if (!current) return { error: '请先选择CubeBun模型' }
    if (
      preference === 'default' ||
      preference === 'local_sources_relaxed' ||
      preference === 'local_sources_strict'
    )
      state.composer.aiPreference = preference
    if (permission === 'review' || (permission === 'full_access' && input.confirm === true))
      state.composer.executionPermission = permission
    await this.storage.workbenchUi.savePartnerState(partner, state)
    this.changed(selection(partner, state))
    return { ok: true }
  }
}
