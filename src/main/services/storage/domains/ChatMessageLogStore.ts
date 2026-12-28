import { isLogInput } from '../../../../shared/workbench/backgroundTasks'
import { ChatHistoryReader } from './ChatHistoryReader'
import { v4 as uuidv4 } from 'uuid'
import type { ChatMessageLogEntry, ChatMessageLogRecord } from '../../../../shared/types'
import type { SqliteCore } from '../sqlite/SqliteCore'
import {
  jsonStringify,
  parseJsonObject,
  toRequiredNumber,
  toRequiredString
} from '../sqlite/sqliteUtils'

type ChatMessageLogRow = {
  id?: unknown
  partner_id?: unknown
  run_id?: unknown
  seq?: unknown
  entry_json?: unknown
  created_at?: unknown
}

const toMessageLogRecord = (row: ChatMessageLogRow): ChatMessageLogRecord | null => {
  const entry = parseJsonObject<ChatMessageLogEntry>(row.entry_json)
  if (!entry) return null
  return {
    id: toRequiredString(row.id),
    partnerId: toRequiredString(row.partner_id),
    runId: toRequiredString(row.run_id),
    seq: toRequiredNumber(row.seq),
    entry,
    createdAt: toRequiredNumber(row.created_at)
  }
}

export type MessageLogScope = { partnerId: string; subagentId?: string }

// Match the partial sequence indexes. A parameterized IS ? cannot select the main-session index.
const messageLogQuery = ({ partnerId, subagentId }: MessageLogScope) =>
  subagentId
    ? { scope: 'partner_id = ? AND subagent_id = ?', params: [partnerId, subagentId] }
    : { scope: 'partner_id = ? AND subagent_id IS NULL', params: [partnerId] }

export const isModelRecord = (record: ChatMessageLogRecord): boolean =>
  !isLogInput(record.entry) || !record.entry.context.displayOnly

export class ChatMessageLogStore {
  readonly history: ChatHistoryReader
  public constructor(private readonly sqlite: SqliteCore) {
    this.history = new ChatHistoryReader(sqlite)
  }

  public async appendBatch(input: {
    partnerId: string
    subagentId?: string
    runId: string
    entries: ChatMessageLogEntry[]
    createdAt?: number
  }): Promise<ChatMessageLogRecord[]> {
    return this.appendBatchSync(input)
  }

  public appendBatchSync(input: {
    partnerId: string
    subagentId?: string
    runId: string
    entries: ChatMessageLogEntry[]
    createdAt?: number
  }): ChatMessageLogRecord[] {
    if (input.entries.length === 0) return []
    return this.sqlite.transaction(() => {
      const { scope, params } = messageLogQuery(input)
      const nextSeq = this.sqlite
        .prepare(`SELECT COALESCE(MAX(seq), 0) + 1 FROM chat_session_message_log WHERE ${scope}`)
        .pluck()
        .get(...params)
      const startSeq = toRequiredNumber(nextSeq, 1)
      const insert = this.sqlite.prepare(
        `
        INSERT INTO chat_session_message_log (id, partner_id, subagent_id, run_id, seq, entry_json, created_at)
        VALUES (@id, @partner_id, @subagent_id, @run_id, @seq, @entry_json, @created_at)
      `
      )
      const baseCreatedAt = input.createdAt != null ? input.createdAt : Date.now()
      const records: ChatMessageLogRecord[] = []
      input.entries.forEach((entry, index) => {
        const seq = startSeq + index
        const record: ChatMessageLogRecord = {
          id: uuidv4(),
          partnerId: input.partnerId,
          runId: input.runId,
          seq,
          entry,
          createdAt: baseCreatedAt + index
        }
        insert.run({
          id: record.id,
          partner_id: record.partnerId,
          subagent_id: input.subagentId || null,
          run_id: record.runId,
          seq: record.seq,
          entry_json: jsonStringify(record.entry),
          created_at: record.createdAt
        })
        records.push(record)
      })
      return records
    })
  }

  public async list(partnerId: string, subagentId?: string): Promise<ChatMessageLogRecord[]> {
    return this.readWindow({ partnerId, subagentId }, [])
  }

  /** Only decode new rows. A deleted range or a reused last seq invalidates the window. */
  public readWindow(input: MessageLogScope, previous: ChatMessageLogRecord[]): ChatMessageLogRecord[] {
    const { scope, params } = messageLogQuery(input)
    const last = previous.at(-1)
    if (last) {
      const retained = this.sqlite
        .prepare(
          `SELECT COUNT(*) FROM chat_session_message_log WHERE ${scope}
           AND seq BETWEEN ? AND ? AND (seq < ? OR id = ?)`
        )
        .pluck()
        .get(...params, previous[0]!.seq, last.seq, last.seq, last.id)
      if (retained !== previous.length) previous = []
    }
    const rows = this.sqlite
      .prepare(`SELECT * FROM chat_session_message_log WHERE ${scope} AND seq > ? ORDER BY seq ASC`)
      .all(...params, previous.at(-1)?.seq ?? -1) as ChatMessageLogRow[]
    return previous.concat(
      rows
        .map(toMessageLogRecord)
        .filter((record): record is ChatMessageLogRecord => record !== null)
    )
  }

  public async listForModel(
    partnerId: string,
    subagentId?: string
  ): Promise<ChatMessageLogRecord[]> {
    return (await this.list(partnerId, subagentId)).filter(isModelRecord)
  }

  /** 只取指定轮次的记录：命中 (partner_id, seq) 索引，避免为分页解析整段历史。 */
  public async listByPartnerRunIds(
    partnerId: string,
    runIds: readonly string[]
  ): Promise<ChatMessageLogRecord[]> {
    const ids = runIds.map((id) => String(id || '').trim()).filter(Boolean)
    if (ids.length === 0) return []
    const placeholders = ids.map(() => '?').join(', ')
    const rows = this.sqlite
      .prepare(
        `SELECT * FROM chat_session_message_log
         WHERE partner_id = ? AND subagent_id IS NULL AND run_id IN (${placeholders})
         ORDER BY seq ASC`
      )
      .all(partnerId, ...ids) as ChatMessageLogRow[]
    return rows
      .map(toMessageLogRecord)
      .filter((record): record is ChatMessageLogRecord => record !== null)
  }

  /** 该伙伴消息覆盖的本地日起点：按天去重，不解析任何消息内容。 */
  public async listDayStarts(partnerId: string): Promise<number[]> {
    const rows = this.sqlite
      .prepare(
        `SELECT DISTINCT date(created_at / 1000, 'unixepoch', 'localtime') AS day
         FROM chat_session_message_log
         WHERE partner_id = ? AND subagent_id IS NULL
           AND json_extract(entry_json, '$.kind') IN ('user', 'task_receipt', 'assistant')
         ORDER BY day ASC`
      )
      .all(partnerId) as { day: string }[]
    return rows
      .map((row) => new Date(`${row.day}T00:00:00`).getTime())
      .filter((value) => Number.isFinite(value))
  }

  public async listPage(input: {
    partnerId: string
    subagentId?: string
    limit: number
    beforeSeq?: number
  }): Promise<{ records: ChatMessageLogRecord[]; hasMoreBefore: boolean }> {
    const safeLimit = Math.max(1, Math.min(500, Number(input.limit || 50)))
    const beforeSeq = Number(input.beforeSeq)
    const params = {
      partner_id: input.partnerId,
      subagent_id: input.subagentId || null,
      before: Number.isFinite(beforeSeq) ? Math.floor(beforeSeq) : null,
      limit: safeLimit + 1
    }
    const rows = this.sqlite
      .prepare(
        `
        SELECT * FROM chat_session_message_log
        WHERE partner_id = @partner_id
          AND subagent_id IS @subagent_id
          AND (@before IS NULL OR seq < @before)
        ORDER BY seq DESC
        LIMIT @limit
      `
      )
      .all(params) as ChatMessageLogRow[]
    const hasMoreBefore = rows.length > safeLimit
    const pageRows = rows.slice(0, safeLimit).reverse()
    return {
      records: pageRows
        .map(toMessageLogRecord)
        .filter((record): record is ChatMessageLogRecord => record !== null),
      hasMoreBefore
    }
  }

  public async listByRun(runId: string): Promise<ChatMessageLogRecord[]> {
    const rows = this.sqlite
      .prepare('SELECT * FROM chat_session_message_log WHERE run_id = ? ORDER BY seq ASC')
      .all(runId) as ChatMessageLogRow[]
    return rows
      .map(toMessageLogRecord)
      .filter((record): record is ChatMessageLogRecord => record !== null)
  }

  public async deleteByPartner(partnerId: string): Promise<void> {
    const safeId = String(partnerId || '').trim()
    if (!safeId) return
    this.sqlite.prepare('DELETE FROM chat_session_message_log WHERE partner_id = ?').run(safeId)
  }
}
