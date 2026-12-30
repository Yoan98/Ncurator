import { randomUUID } from 'node:crypto'
import { SqliteCore } from '../storage/sqlite/SqliteCore'
import { PartnerStore } from '../storage/domains/PartnerStore'
import { AiRunStore } from '../storage/domains/AiRunStore'
import { AiSubagentStore } from '../storage/domains/AiSubagentStore'
import { ChatMessageLogStore } from '../storage/domains/ChatMessageLogStore'
import { ChatRunService, type ChatRunServiceDeps } from './ChatRunService'
import { getAiContextUsage } from './contextUsage'
import type { WorkbenchUiStore } from '../storage/domains/WorkbenchUiStore'
import { getToolsetAccess } from './human/toolsets'
import { isToolAllowed } from './run/toolPolicy'
import type {
  AiContextUsageRequest,
  ChatMessageLogRecord,
  ChatSubmitRequest,
  ChatSubmitResponse
} from '../../../shared/types'

// Keep each model call and its receipt together. Old tool results must not expose
// history lookups to a side chat, even if the main answer also used other tools.
export function* sideChatContext(
  records: ChatMessageLogRecord[],
  inherited: Set<string>,
  getToolPreferences?: ChatRunServiceDeps['getToolPreferences']
) {
  const role = { sideChat: true, isSubagent: false, getToolPreferences }
  const { isLoadable } = getToolsetAccess(role)
  const omitted = new Set<string>()
  for (const { entry, runId, seq, createdAt } of records) {
    if (!inherited.has(runId) || entry.kind === 'terminal_sessions') continue
    if (
      entry.kind === 'annotation' &&
      entry.eventType !== 'compaction_checkpoint'
    )
      continue
    if (
      entry.kind === 'tool' &&
      (omitted.has(entry.toolCallId) || !isToolAllowed(role, entry.toolName))
    )
      continue
    if (entry.kind !== 'assistant') {
      yield { seq, createdAt, entry }
      continue
    }
    omitted.clear()
    const toolCalls = entry.toolCalls.filter((call) => {
      const groups = 'toolsetNames' in call.args ? call.args.toolsetNames : undefined
      const allowed =
        isToolAllowed(role, call.name) &&
        (call.name !== 'load_toolset' ||
          (Array.isArray(groups) && groups.every((id) => typeof id === 'string' && isLoadable(id))))
      if (!allowed) omitted.add(call.id)
      return allowed
    })
    if (toolCalls.length || entry.content) yield { seq, createdAt, entry: { ...entry, toolCalls } }
  }
}

type Session = { owner: string; closing?: Promise<void>; pending?: Promise<ChatSubmitResponse> }

// A session key partitions the same run engine's queues, transcripts, terminals and temporary files.
// The actual partner still owns skills, memory, workspace changes and preferences.
export class SideChats {
  private readonly db = new SqliteCore(':memory:')
  private readonly sessions = new Map<string, Session>()
  private readonly chatMessageLogStore = new ChatMessageLogStore(this.db)
  readonly partners = new PartnerStore(this.db)
  readonly runs: ChatRunService
  constructor(
    private readonly main: ChatRunServiceDeps,
    onChange: () => void,
    activity: (running: boolean) => void
  ) {
    this.runs = new ChatRunService({
      ...main,
      partnerStore: this.partners,
      chatMessageLogStore: this.chatMessageLogStore,
      aiRunStore: new AiRunStore(this.db),
      subagentStore: new AiSubagentStore(this.db),
      sideOwner: (id) => this.owner(id),
      recordLlmIo: undefined,
      onRunTerminal: async () => onChange(),
      onQuestionRequired: async () => onChange(),
      onExecutionActivityChange: activity
    })
  }
  owner(id: string) {
    return this.sessions.get(id)?.owner
  }
  getContextUsage(
    { partnerId: id, mainModel }: AiContextUsageRequest,
    workbenchUiStore: WorkbenchUiStore
  ) {
    const owner = this.owner(id)
    if (!owner) throw new Error('session unavailable')
    return getAiContextUsage({
      partnerId: id,
      modelOwnerId: owner,
      mainModel,
      chatMessageLogStore: this.chatMessageLogStore,
      workbenchUiStore,
      sample: this.runs.getContextUsageSample(id)
    })
  }
  entries() {
    return this.sessions.entries()
  }
  hasRun(runId: string) {
    return (
      this.sessions.size > 0 &&
      (this.runs.ownsInteraction(runId) ||
        Boolean(this.db.prepare('SELECT 1 FROM ai_run WHERE id=?').get(runId)))
    )
  }
  async open(owner: string) {
    const partner = await this.main.partnerStore.getPartner(owner)
    if (!partner) throw new Error('partner not found')
    const [runs, records] = await Promise.all([
      this.main.aiRunStore.listRunsByPartner(owner),
      this.main.chatMessageLogStore.listForModel(owner)
    ])
    const complete = new Set(
      runs.filter((r) => r.status === 'completed').map((r) => r.conversationRunId ?? r.id)
    )
    const inherited = new Set(
      runs
        .filter(
          (r) =>
            complete.has(r.conversationRunId ?? r.id) &&
            ['completed', 'continued'].includes(r.status)
        )
        .map((r) => r.id)
    )
    const id = 'side-' + randomUUID()
    this.db.initialize()
    this.db.transaction(() => {
      this.db
        .prepare(
          'INSERT INTO partner(id,name,avatar_shape,avatar_color,created_at,updated_at,last_viewed_at) VALUES(?,?,?,?,?,?,?)'
        )
        .run(
          id,
          partner.name,
          partner.avatar_shape,
          partner.avatar_color,
          Date.now(),
          Date.now(),
          Date.now()
        )
      // Keep original sequence numbers for compaction checkpoints. No inherited UI messages/runs.
      const insert = this.db.prepare(
        'INSERT INTO chat_session_message_log(id,partner_id,run_id,seq,entry_json,created_at) VALUES(?,?,?,?,?,?)'
      )
      const context = sideChatContext(records, inherited, this.main.getToolPreferences)
      for (const { seq, createdAt, entry } of context) {
        insert.run(randomUUID(), id, 'context', seq, JSON.stringify(entry), createdAt)
      }
    })
    this.sessions.set(id, { owner })
    return id
  }
  async submit(payload: ChatSubmitRequest) {
    const session = this.sessions.get(payload.partnerId)
    if (!session || session.closing || session.pending) throw new Error('session unavailable')
    const request = this.runs.submit(payload)
    session.pending = request
    try {
      return await request
    } finally {
      session.pending = undefined
    }
  }
  async close(id: string) {
    const session = this.sessions.get(id)
    if (!session) return
    if (session.closing) return session.closing
    session.closing = (async () => {
      await session.pending?.catch(() => undefined)
      await this.runs.deletePartner(id)
      await this.main.browserUseService?.closeSideChatTabs(id)
      this.sessions.delete(id)
    })()
    try {
      await session.closing
    } finally {
      session.closing = undefined
    }
  }
  async closeAll(owner?: string) {
    await Promise.all(
      [...this.sessions]
        .filter(([, s]) => !owner || owner === s.owner)
        .map(([id]) => this.close(id))
    )
  }
  async shutdown() {
    await this.closeAll()
    this.runs.beginShutdown()
    this.db.close()
  }
}
