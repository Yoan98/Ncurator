import type {
  AiArtifactRef,
  AiApprovalSource,
  AiRunApprovalBatchDecisionRequest,
  AiRunRecord,
  AiRunStatus,
  ChatAttachment,
  ChatMessageLogAnnotationEntry,
  SelectedReference
} from '../../../../shared/types'
import type { SqliteCore } from '../sqlite/SqliteCore'
import { ChatMessageLogStore } from './ChatMessageLogStore'
import {
  buildInClause,
  buildWhere,
  jsonStringify,
  parseJsonArray,
  parseJsonObject,
  toOptionalNumber,
  toRequiredNumber,
  toRequiredString
} from '../sqlite/sqliteUtils'
import { clipPartnerListPreview } from '../../../../shared/workbench/conversationProjection'

type AiRunRow = {
  id?: unknown
  partner_id?: unknown
  user_message_id?: unknown
  assistant_message_id?: unknown
  status?: unknown
  input?: unknown
  selected_references_json?: unknown
  attachments_json?: unknown
  model_name?: unknown
  main_model_json?: unknown
  execution_permission?: string | null
  partial_answer?: unknown
  partial_answer_role?: unknown
  final_answer?: unknown
  error?: unknown
  failure_code?: unknown
  failure_raw_message?: unknown
  pending_approval_json?: unknown
  pending_interaction_json?: unknown
  pending_messages_json?: unknown
  artifacts_json?: unknown
  created_at?: unknown
  updated_at?: unknown
  finished_at?: unknown
}

const normalizeRunStatus = (value: unknown): AiRunStatus => {
  const status = String(value || '')
  if (
    status === 'running' ||
    status === 'waiting_human' ||
    status === 'waiting_approval' ||
    status === 'continued' ||
    status === 'context_only' ||
    status === 'completed' ||
    status === 'failed' ||
    status === 'cancelled'
  ) {
    return status
  }
  return 'failed'
}

const normalizeExecutionPermission = (value: string): AiRunRecord['executionPermission'] =>
  value === 'full_access' ? 'full_access' : 'review'

const toRunRecord = (row: AiRunRow): AiRunRecord => ({
  id: toRequiredString(row.id),
  partnerId: toRequiredString(row.partner_id),
  userMessageId: toRequiredString(row.user_message_id),
  assistantMessageId: toRequiredString(row.assistant_message_id),
  status: normalizeRunStatus(row.status),
  input: toRequiredString(row.input),
  selectedReferences: parseJsonArray<SelectedReference>(row.selected_references_json),
  attachments: parseJsonArray<ChatAttachment>(row.attachments_json),
  modelName: row.model_name ? String(row.model_name) : undefined,
  mainModel: parseJsonObject<AiRunRecord['mainModel']>(row.main_model_json),
  executionPermission: normalizeExecutionPermission(row.execution_permission || ''),
  partialAnswer: toRequiredString(row.partial_answer),
  partialAnswerRole: row.partial_answer_role === 'thought' ? 'thought' : 'answer',
  finalAnswer: row.final_answer ? String(row.final_answer) : undefined,
  error: row.error ? String(row.error) : undefined,
  failureCode: row.failure_code
    ? (String(row.failure_code) as AiRunRecord['failureCode'])
    : undefined,
  failureRawMessage: row.failure_raw_message ? String(row.failure_raw_message) : undefined,
  pendingApproval: parseJsonObject<AiRunRecord['pendingApproval']>(row.pending_approval_json),
  pendingInteraction: parseJsonObject<AiRunRecord['pendingInteraction']>(
    row.pending_interaction_json
  ),
  pendingMessages: parseJsonArray<NonNullable<AiRunRecord['pendingMessages']>[number]>(
    row.pending_messages_json
  ),
  artifacts: parseJsonArray<AiArtifactRef>(row.artifacts_json),
  createdAt: toRequiredNumber(row.created_at),
  updatedAt: toRequiredNumber(row.updated_at),
  finishedAt: toOptionalNumber(row.finished_at)
})

export class AiRunStore {
  public constructor(private readonly sqlite: SqliteCore) {}

  public async saveRun(record: AiRunRecord): Promise<void> {
    this.sqlite
      .prepare(
        `
        INSERT INTO ai_run (
          id, partner_id, user_message_id, assistant_message_id, status, input,
          selected_references_json, attachments_json, model_name,
          main_model_json, execution_permission,
          partial_answer, partial_answer_role, final_answer, error, failure_code, failure_raw_message,
          pending_approval_json, pending_interaction_json, pending_messages_json,
          artifacts_json, created_at, updated_at, finished_at
        ) VALUES (
          @id, @partner_id, @user_message_id, @assistant_message_id, @status, @input,
          @selected_references_json, @attachments_json, @model_name,
          @main_model_json, @execution_permission,
          @partial_answer, @partial_answer_role, @final_answer, @error, @failure_code, @failure_raw_message,
          @pending_approval_json, @pending_interaction_json, @pending_messages_json,
          @artifacts_json, @created_at, @updated_at, @finished_at
        )
        ON CONFLICT(id) DO UPDATE SET
          partner_id = excluded.partner_id,
          user_message_id = excluded.user_message_id,
          assistant_message_id = excluded.assistant_message_id,
          status = excluded.status,
          input = excluded.input,
          selected_references_json = excluded.selected_references_json,
          attachments_json = excluded.attachments_json,
          model_name = excluded.model_name,
          main_model_json = excluded.main_model_json,
          execution_permission = excluded.execution_permission,
          partial_answer = excluded.partial_answer,
          partial_answer_role = excluded.partial_answer_role,
          final_answer = excluded.final_answer,
          error = excluded.error,
          failure_code = excluded.failure_code,
          failure_raw_message = excluded.failure_raw_message,
          pending_approval_json = excluded.pending_approval_json,
          pending_interaction_json = excluded.pending_interaction_json,
          pending_messages_json = excluded.pending_messages_json,
          artifacts_json = excluded.artifacts_json,
          updated_at = excluded.updated_at,
          finished_at = excluded.finished_at
      `
      )
      .run({
        id: record.id,
        partner_id: record.partnerId,
        user_message_id: record.userMessageId,
        assistant_message_id: record.assistantMessageId,
        status: record.status,
        input: record.input,
        selected_references_json: jsonStringify(record.selectedReferences),
        attachments_json: jsonStringify(record.attachments),
        model_name: record.modelName || null,
        main_model_json: jsonStringify(record.mainModel),
        execution_permission: record.executionPermission || 'review',
        partial_answer: record.partialAnswer || '',
        partial_answer_role: record.partialAnswerRole || 'answer',
        final_answer: record.finalAnswer || null,
        error: record.error || null,
        failure_code: record.failureCode || null,
        failure_raw_message: record.failureRawMessage || null,
        pending_approval_json: jsonStringify(record.pendingApproval),
        pending_interaction_json: jsonStringify(record.pendingInteraction),
        pending_messages_json: jsonStringify(record.pendingMessages),
        artifacts_json: jsonStringify(record.artifacts),
        created_at: record.createdAt,
        updated_at: record.updatedAt,
        finished_at: record.finishedAt ?? null
      })
  }

  public async getRun(runId: string): Promise<AiRunRecord | null> {
    const row = this.sqlite.prepare('SELECT * FROM ai_run WHERE id = ?').get(runId) as
      | AiRunRow
      | undefined
    return row ? toRunRecord(row) : null
  }

  public async listRunsByPartner(
    partnerId: string,
    statuses?: AiRunStatus[]
  ): Promise<AiRunRecord[]> {
    const params: Record<string, string | number | null> = { partner_id: partnerId }
    const where = buildWhere([
      'partner_id = @partner_id',
      buildInClause('status', statuses, params, 'status')
    ])
    const rows = this.sqlite
      .prepare(`SELECT * FROM ai_run WHERE ${where} ORDER BY created_at ASC`)
      .all(params) as AiRunRow[]
    return rows.map(toRunRecord)
  }

  public async listRunsPage(input: {
    partnerId: string
    limit: number
    beforeCreatedAt?: number
  }): Promise<{ runs: AiRunRecord[]; hasMoreBefore: boolean }> {
    const safeLimit = Math.max(1, Math.min(100, Number(input.limit || 50)))
    const beforeCreatedAt = Number(input.beforeCreatedAt)
    const params = {
      partner_id: input.partnerId,
      before: Number.isFinite(beforeCreatedAt) ? Math.floor(beforeCreatedAt) : null,
      limit: safeLimit + 1
    }
    const rows = this.sqlite
      .prepare(
        `
        SELECT * FROM ai_run
        WHERE partner_id = @partner_id
          AND (@before IS NULL OR created_at < @before)
        ORDER BY created_at DESC
        LIMIT @limit
      `
      )
      .all(params) as AiRunRow[]
    const hasMoreBefore = rows.length > safeLimit
    const pageRows = rows.slice(0, safeLimit).reverse()
    return { runs: pageRows.map(toRunRecord), hasMoreBefore }
  }

  public async listRunsByMessageIds(
    partnerId: string,
    messageIds: string[]
  ): Promise<AiRunRecord[]> {
    const ids = messageIds.map((id) => String(id || '').trim()).filter(Boolean)
    if (ids.length === 0) return []
    const params: Record<string, string | number | null> = { partner_id: partnerId }
    const where = buildWhere([
      'partner_id = @partner_id',
      buildInClause('assistant_message_id', ids, params, 'message_id')
    ])
    const rows = this.sqlite
      .prepare(`SELECT * FROM ai_run WHERE ${where} ORDER BY created_at ASC`)
      .all(params) as AiRunRow[]
    return rows.map(toRunRecord)
  }

  public async listRunsByStatuses(statuses: AiRunStatus[]): Promise<AiRunRecord[]> {
    const params: Record<string, string | number | null> = {}
    const where = buildWhere([buildInClause('status', statuses, params, 'status')])
    const rows = this.sqlite
      .prepare(`SELECT * FROM ai_run WHERE ${where} ORDER BY created_at ASC`)
      .all(params) as AiRunRow[]
    return rows.map(toRunRecord)
  }

  public async listLatestUserInputs(): Promise<
    Map<string, { preview: string | null; createdAt: number }>
  > {
    const rows = this.sqlite
      .prepare(
        `
        SELECT partner_id, input, attachments_json, created_at
        FROM (
          SELECT
            partner_id,
            input,
            attachments_json,
            created_at,
            ROW_NUMBER() OVER (PARTITION BY partner_id ORDER BY created_at DESC, rowid DESC) AS rn
          FROM ai_run
        )
        WHERE rn = 1
      `
      )
      .all() as Pick<AiRunRow, 'partner_id' | 'input' | 'attachments_json' | 'created_at'>[]
    const latest = new Map<string, { preview: string | null; createdAt: number }>()
    for (const row of rows) {
      latest.set(toRequiredString(row.partner_id), {
        preview: clipPartnerListPreview(
          toRequiredString(row.input),
          parseJsonArray<ChatAttachment>(row.attachments_json)
        ),
        createdAt: toRequiredNumber(row.created_at)
      })
    }
    return latest
  }

  public async listPartnerIdsByRunStatuses(statuses: AiRunStatus[]): Promise<string[]> {
    const params: Record<string, string | number | null> = {}
    const where = buildWhere([buildInClause('status', statuses, params, 'status')])
    const rows = this.sqlite
      .prepare(`SELECT DISTINCT partner_id FROM ai_run WHERE ${where}`)
      .all(params) as Array<{ partner_id?: unknown }>
    return rows.map((row) => toRequiredString(row.partner_id)).filter(Boolean)
  }

  private saveApprovalState(
    run: AiRunRecord,
    pendingApproval: AiRunRecord['pendingApproval'] | null | undefined,
    entries: ChatMessageLogAnnotationEntry[],
    statusOverride?: AiRunStatus
  ): AiRunRecord {
    const now = Date.now()
    new ChatMessageLogStore(this.sqlite).appendBatchSync({
      partnerId: run.partnerId,
      runId: run.id,
      entries,
      createdAt: now
    })
    // Undefined records a queued request without replacing a visible question or approval.
    if (pendingApproval === undefined && statusOverride === undefined) return run
    const approval =
      pendingApproval === undefined ? run.pendingApproval : pendingApproval || undefined
    const pendingInteraction: AiRunRecord['pendingInteraction'] =
      pendingApproval === undefined
        ? run.pendingInteraction
        : pendingApproval
          ? {
              kind: 'approval',
              interactionId: pendingApproval.batchId,
              batchId: pendingApproval.batchId,
              items: pendingApproval.items,
              source: pendingApproval.source
            }
          : undefined
    const status =
      statusOverride ??
      (pendingApproval === undefined
        ? run.status
        : pendingApproval
          ? 'waiting_approval'
          : 'running')
    this.sqlite
      .prepare(
        `
      UPDATE ai_run SET status = @status, pending_approval_json = @approval,
        pending_interaction_json = @interaction, updated_at = @now WHERE id = @id
    `
      )
      .run({
        id: run.id,
        status,
        approval: jsonStringify(approval),
        interaction: jsonStringify(pendingInteraction),
        now
      })
    return {
      ...run,
      status,
      pendingApproval: approval,
      pendingInteraction,
      updatedAt: now
    }
  }

  public async saveApprovalTransition(input: {
    runId: string
    pendingApproval?: AiRunRecord['pendingApproval'] | null
    entries: ChatMessageLogAnnotationEntry[]
    status?: AiRunStatus
  }): Promise<AiRunRecord> {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.prepare('SELECT * FROM ai_run WHERE id = ?').get(input.runId) as
        | AiRunRow
        | undefined
      if (!row) throw new Error('run not found')
      return this.saveApprovalState(
        toRunRecord(row),
        input.pendingApproval,
        input.entries,
        input.status
      )
    })
  }

  public async decideApprovalBatchTransaction(input: {
    runId: string
    request: AiRunApprovalBatchDecisionRequest
    source?: AiApprovalSource
    nextApproval?: AiRunRecord['pendingApproval']
  }): Promise<{ ok: boolean; run?: AiRunRecord; error?: string }> {
    return this.sqlite.transaction(() => {
      const row = this.sqlite.prepare('SELECT * FROM ai_run WHERE id = ?').get(input.runId) as
        | AiRunRow
        | undefined
      if (!row) return { ok: false, error: 'run not found' }
      const run = toRunRecord(row)
      const batch = run.pendingApproval
      if (
        run.status !== 'waiting_approval' ||
        !batch ||
        batch.batchId !== input.request.batchId ||
        input.request.runId !== input.runId
      ) {
        return { ok: false, error: 'approval batch not found' }
      }
      if (
        batch.source?.childRunId !== input.source?.childRunId ||
        batch.source?.name !== input.source?.name ||
        batch.source?.parentToolCallId !== input.source?.parentToolCallId
      ) {
        return { ok: false, error: 'approval source does not match executor' }
      }
      const itemIds = new Set(batch.items.map((item) => item.itemId))
      const decisions = input.request.decisions
      if (
        decisions.length !== itemIds.size ||
        decisions.some(
          (decision) =>
            !itemIds.delete(decision.itemId) ||
            !['approve', 'reject', 'guide'].includes(decision.action) ||
            (decision.action === 'guide' && !decision.message?.trim())
        )
      )
        return { ok: false, error: 'invalid approval decisions' }
      return {
        ok: true,
        run: this.saveApprovalState(run, input.nextApproval || null, [
          {
            kind: 'annotation',
            eventType: 'approval_decided',
            payload: {
              batchId: batch.batchId,
              taskId: batch.taskId,
              source: batch.source,
              decisions
            }
          }
        ])
      }
    })
  }

  public async deleteRunsByPartner(partnerId: string): Promise<void> {
    this.sqlite.prepare('DELETE FROM ai_run WHERE partner_id = ?').run(partnerId)
  }

  public async deleteRunsByIds(runIds: string[]): Promise<void> {
    const ids = runIds.map((id) => String(id || '').trim()).filter(Boolean)
    if (ids.length === 0) return
    this.sqlite.transaction(() => {
      const deleteRun = this.sqlite.prepare('DELETE FROM ai_run WHERE id = ?')
      const deleteMessages = this.sqlite.prepare(
        'DELETE FROM chat_session_message_log WHERE run_id = ?'
      )
      for (const id of ids) {
        deleteRun.run(id)
        deleteMessages.run(id)
      }
    })
  }
}
