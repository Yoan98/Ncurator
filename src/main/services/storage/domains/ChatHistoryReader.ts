import { randomUUID } from 'node:crypto'
import type { SqliteCore } from '../sqlite/SqliteCore'

export type HistoryQuery = { query?: string; startDate?: string; endDate?: string; cursor?: string }
type Position = {
  partnerId: string
  query: string
  from: number
  until: number
  before: number
  beforeAt: number
  anchor?: string
  part: number
  offset: number
}
type HistoryRow = { id: string; at: number; ordinal: number; questions: string; answer: string }
const expired = '续读标记已失效，请重新查询。'
const pad = (value: number) => String(value).padStart(2, '0')
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
function localDay(value: string, next = false) {
  const d = new Date(value + 'T00:00:00')
  if (!Number.isFinite(d.getTime()) || day(d) !== value) return NaN
  if (next) d.setDate(d.getDate() + 1)
  return d.getTime()
}

// Only read user text and delivery answers. Tool output and compaction records never enter the search.
export class ChatHistoryReader {
  private readonly pages = new Map<string, Position>()
  constructor(private readonly sqlite: SqliteCore) {}
  read(partnerId: string, args: HistoryQuery): string {
    let pos: Position
    if (args.cursor !== undefined) {
      if (Object.keys(args).some((k) => k !== 'cursor'))
        return '续读时只传 cursor。更改检索条件时请省略 cursor。'
      const saved = this.pages.get(args.cursor)
      if (!saved || saved.partnerId !== partnerId) return expired
      pos = saved
    } else {
      const query = args.query?.trim() ?? ''
      if (args.query !== undefined && !query)
        return 'query 不能为空白。查看最近记录时请省略 query。'
      const from = args.startDate === undefined ? 0 : localDay(args.startDate)
      const until =
        args.endDate === undefined ? Number.MAX_SAFE_INTEGER : localDay(args.endDate, true)
      if (!Number.isFinite(from)) return 'startDate 不是有效日期，请使用 YYYY-MM-DD。'
      if (!Number.isFinite(until)) return 'endDate 不是有效日期，请使用 YYYY-MM-DD。'
      if (from >= until) return 'startDate 不能晚于 endDate。'
      pos = {
        partnerId,
        query,
        from,
        until,
        before: Number.MAX_SAFE_INTEGER,
        beforeAt: Number.MAX_SAFE_INTEGER,
        part: 0,
        offset: 0
      }
    }
    try {
      const rows = this.sqlite
        .prepare(
          `
        WITH messages AS (
          SELECT COALESCE(r.conversation_run_id,r.id) AS turn, l.seq,
            json_extract(l.entry_json, '$.input') AS input
          FROM chat_session_message_log l JOIN ai_run r ON r.id=l.run_id AND r.partner_id=l.partner_id
          WHERE l.partner_id=@partnerId AND l.subagent_id IS NULL AND r.status IN ('completed','continued')
            AND json_extract(l.entry_json,'$.kind')='user'
            AND COALESCE(json_extract(l.entry_json,'$.context.source'),'') NOT IN ('subagent','termination')
            AND NOT COALESCE(json_extract(l.entry_json,'$.context.displayOnly'),0)
        ), turns AS (
          SELECT r.id, r.created_at AS at, r.rowid AS ordinal,
            json_group_array(m.input ORDER BY m.seq) AS questions,
            COALESCE(r.final_answer,(SELECT json_extract(l.entry_json,'$.content')
              FROM chat_session_message_log l WHERE l.run_id=r.id AND l.partner_id=r.partner_id AND l.subagent_id IS NULL
                AND json_extract(l.entry_json,'$.kind')='assistant' AND json_array_length(l.entry_json,'$.toolCalls')=0
              ORDER BY l.seq DESC LIMIT 1),'') AS answer,
            MAX(instr(lower(m.input),lower(@query))) AS hit
          FROM ai_run r JOIN messages m ON m.turn=COALESCE(r.conversation_run_id,r.id)
          WHERE r.partner_id=@partnerId AND r.status='completed' AND r.created_at>=@from AND r.created_at<@until
            AND (r.created_at<@beforeAt OR (r.created_at=@beforeAt AND r.rowid<=@before))
          GROUP BY r.id
        )
        SELECT * FROM turns WHERE hit>0 OR instr(lower(answer),lower(@query))>0
        ORDER BY at DESC,ordinal DESC LIMIT 6
      `
        )
        .all(pos) as HistoryRow[]
      if (pos.anchor && rows[0]?.id !== pos.anchor) return expired
      if (!rows.length)
        return pos.query || args.startDate || args.endDate
          ? '未找到匹配的历史对话。'
          : '当前伙伴暂无可读取的历史对话。'
      let text = ''
      const more = (row: HistoryRow, part = 0, offset = 0) => {
        const cursor = 'h_' + randomUUID()
        if (this.pages.size >= 128) this.pages.delete(this.pages.keys().next().value!)
        this.pages.set(cursor, {
          ...pos,
          before: row.ordinal,
          beforeAt: row.at,
          anchor: row.id,
          part,
          offset
        })
        return text.trimEnd() + '\n\n[续读] cursor=' + cursor
      }
      for (const [index, row] of rows.entries()) {
        if (index >= 5 || text.length > 3750) return more(row)
        const at = new Date(row.at)
        const parts = [...(JSON.parse(row.questions) as string[]), row.answer]
        const part = index === 0 ? pos.part : 0
        text += `[主对话 · ${day(at)} ${pad(at.getHours())}:${pad(at.getMinutes())}]\n`
        for (let i = part; i < parts.length; i++) {
          const offset = index === 0 && i === part ? pos.offset : 0
          const value = parts[i].replace(/\r\n?|\u2028|\u2029/g, '\n').replace(/^/gm, '> ')
          if (text.length > 3890) return more(row, i, offset)
          text += (i === parts.length - 1 ? '助手' : '用户') + (offset ? '（续）\n> ' : '\n')
          let end = offset + 3930 - text.length
          if (/[\uD800-\uDBFF]/.test(value.charAt(end - 1))) end--
          text += value.slice(offset, end) + '\n'
          if (end < value.length) return more(row, i, end)
        }
        text += '\n'
      }
      return text.trimEnd()
    } catch {
      return '读取会话历史失败，请稍后重试。'
    }
  }
}
