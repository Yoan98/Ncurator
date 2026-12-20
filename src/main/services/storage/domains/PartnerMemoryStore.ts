import {
  PARTNER_MEMORY_LIMITS,
  type PartnerMemory,
  type PartnerMemorySnapshot,
  type PartnerMemoryUpdateRequest,
  type PartnerMemoryUpdateResult
} from '../../../../shared/partnerMemory'
import { applyUniqueTextEdits, type TextEdit } from '../../../utils/textEdits'
import type { SqliteCore } from '../sqlite/SqliteCore'

type MemoryRow = PartnerMemory & { enabled: number }
export type MemoryChange =
  | { action: 'append'; content: string }
  | { action: 'edit'; edits: TextEdit[] }

export class PartnerMemoryStore {
  public onChanged?: (snapshot: PartnerMemorySnapshot) => void

  public constructor(private readonly sqlite: SqliteCore) {}

  public ensure(partnerId: string): void {
    if (!this.sqlite.prepare('SELECT id FROM partner WHERE id = ?').get(partnerId))
      throw new Error('Partner not found')
    this.sqlite
      .prepare('INSERT OR IGNORE INTO partner_memory (partner_id) VALUES (?)')
      .run(partnerId)
  }

  public get(partnerId: string): PartnerMemorySnapshot {
    const query = this.sqlite.prepare(
      'SELECT enabled, confirmed, draft, revision FROM partner_memory WHERE partner_id = ?'
    )
    let row = query.get(partnerId) as MemoryRow | undefined
    if (!row) {
      this.ensure(partnerId)
      row = query.get(partnerId) as MemoryRow
    }
    const { enabled, ...partner } = row
    const global = this.sqlite
      .prepare('SELECT confirmed, revision FROM global_memory WHERE id = 1')
      .get() as PartnerMemorySnapshot['global']
    return { partnerId, enabled: enabled === 1, partner, global }
  }

  public setEnabled(partnerId: string, enabled: boolean): void {
    this.sqlite.transaction(() => {
      this.ensure(partnerId)
      this.sqlite
        .prepare(
          'UPDATE partner_memory SET enabled = ?, revision = revision + 1 WHERE partner_id = ? AND enabled != ?'
        )
        .run(Number(enabled), partnerId, Number(enabled))
    })
  }

  public notify(partnerId: string): void {
    this.onChanged?.(this.get(partnerId))
  }

  public propose(partnerId: string, change: MemoryChange): void {
    this.sqlite.transaction(() => {
      const { partner: memory, enabled } = this.get(partnerId)
      if (!enabled) throw new Error('用户未开启当前伙伴的长期记忆。')
      const current = memory.draft ?? memory.confirmed
      const next =
        change.action === 'append'
          ? [current, change.content.replace(/\r\n?/g, '\n')].filter(Boolean).join('\n')
          : applyUniqueTextEdits(current, change.edits, '最新记忆')
      if (next === current) throw new Error('记忆修改内容为空')
      this.write(partnerId, memory, memory.confirmed, next)
    })
    this.notify(partnerId)
  }

  public update(request: PartnerMemoryUpdateRequest): PartnerMemoryUpdateResult {
    const status = this.sqlite.transaction(() => {
      const { partner: memory, global } = this.get(request.partnerId)
      if (request.scope === 'global') {
        if (request.action !== 'write' || typeof request.content !== 'string')
          throw new Error('Invalid global memory update')
        if (request.revision !== global.revision) return 'conflict' as const
        const content = request.content.replace(/\r\n?/g, '\n')
        this.checkLength(content, PARTNER_MEMORY_LIMITS.global)
        this.sqlite
          .prepare(
            'UPDATE global_memory SET confirmed = ?, revision = revision + 1 WHERE id = 1 AND confirmed != ?'
          )
          .run(content, content)
        return 'saved' as const
      }
      if (request.scope !== 'partner') throw new Error('Invalid memory scope')
      if (request.revision !== memory.revision) return 'conflict' as const
      if (request.action === 'write') {
        if (typeof request.content !== 'string') throw new Error('content is required')
        const content = request.content.replace(/\r\n?/g, '\n')
        this.write(
          request.partnerId,
          memory,
          memory.draft === null ? content : memory.confirmed,
          memory.draft === null ? null : content
        )
      } else if (request.action === 'accept') {
        if (memory.draft === null) throw new Error('No pending memory change')
        this.write(request.partnerId, memory, memory.draft, null)
      } else if (request.action === 'reject') {
        this.write(request.partnerId, memory, memory.confirmed, null)
      } else throw new Error('Invalid memory action')
      return 'saved' as const
    })
    const snapshot = this.get(request.partnerId)
    if (status === 'saved') this.onChanged?.(snapshot)
    return { status, snapshot }
  }

  private checkLength(text: string, limit: number): void {
    if ([...text].length > limit) throw new Error(`记忆超过 ${limit} 个字符的上限`)
  }

  private write(
    partnerId: string,
    memory: PartnerMemory,
    confirmed: string,
    draft: string | null
  ): void {
    const normalizedDraft = draft === confirmed ? null : draft
    // The separator between two full legacy sections can put a migrated text over the limit.
    if (confirmed !== memory.confirmed && confirmed !== memory.draft)
      this.checkLength(confirmed, PARTNER_MEMORY_LIMITS.partner)
    if (normalizedDraft !== null) this.checkLength(normalizedDraft, PARTNER_MEMORY_LIMITS.partner)
    if (confirmed === memory.confirmed && normalizedDraft === memory.draft) return
    this.sqlite
      .prepare(
        'UPDATE partner_memory SET confirmed = ?, draft = ?, revision = revision + 1 WHERE partner_id = ?'
      )
      .run(confirmed, normalizedDraft, partnerId)
  }
}
