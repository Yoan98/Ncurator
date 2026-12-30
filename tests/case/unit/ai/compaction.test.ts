import { describe, expect, it } from 'vitest'
import {
  planCompaction,
  retainToolsets,
  hasCompressibleCompactionHistory
} from '../../../../src/main/services/ai/human/memory/compaction'
import { estimateTextTokens } from '../../../../src/main/services/ai/human/utils/tokenEstimate'
import type { ChatMessageLogEntry, ChatMessageLogRecord } from '../../../../src/shared/types'

const user = (
  messageId: string,
  content: string
): Extract<ChatMessageLogEntry, { kind: 'user' }> => ({
  kind: 'user',
  messageId,
  input: 'plain request',
  content,
  context: { selectedReferences: [], attachments: [] }
})
const answer: ChatMessageLogEntry = { kind: 'assistant', content: '完成', toolCalls: [] }
const log = (...entries: ChatMessageLogEntry[]): ChatMessageLogRecord[] =>
  entries.map((entry, i) => ({
    id: String(i),
    seq: i + 1,
    entry,
    createdAt: i,
    partnerId: 'p',
    runId: 'r'
  }))
const ctx = { isSubagent: false, listAgents: () => [] }

describe('compaction input', () => {
  it('keeps newest snapshots in chronological order, truncating only the boundary by tokens', () => {
    const latest = '最新修正：按原工作区的附件处理。'
    const earlier = '开头' + '🖼'.repeat(100) + '末尾'
    const records = log(
      user('old', '旧要求'),
      answer,
      user('middle', earlier),
      answer,
      user('latest', latest),
      answer
    )
    const budget = estimateTextTokens(latest) + 20
    const keep = planCompaction(records.reverse(), budget)!.retainedUserMessages
    expect(keep.map((x) => x.messageId)).toEqual(['middle', 'latest'])
    expect(keep[0].content).toMatch(/^开头.*省略.*末尾$/s)
    expect(keep[0].content).not.toContain('�')
    expect(keep[1].content).toBe(latest)
    expect(keep.reduce((total, u) => total + estimateTextTokens(u.content), 0)).toBeLessThanOrEqual(
      budget
    )
    expect(planCompaction(records, estimateTextTokens(latest))!.retainedUserMessages).toEqual([
      keep[1]
    ])
  })
  it('budgets the compact view while summarizing the full selection and leaving new input pending', () => {
    const first = user('first', '请保留历史时间。')
    const retainedContent = '复核 [index.ts] 的第 2–500 行。'
    const selected = {
      ...user('selected', retainedContent + '长选区'.repeat(2000)),
      retainedContent
    }
    const pending = user('pending', '接下来更新这份文件。')
    const budget = estimateTextTokens(first.content) + estimateTextTokens(retainedContent)
    const plan = planCompaction(log(first, answer, selected, answer, pending), budget)!
    expect(plan.entries).toEqual([first, answer, selected, answer])
    expect(plan.pendingInputCount).toBe(1)
    expect(plan.retainedUserMessages).toEqual([
      { messageId: 'first', content: first.content },
      { messageId: 'selected', content: retainedContent }
    ])
  })
  it('keeps each authored snapshot and question reply, no display-only data, receipt or image body', () => {
    const u = user('feedback', '对应截图：/tmp/selected.png')
    const question = user('answer', '答复')
    const entries = log(
      u,
      { ...u, messageId: 'same' },
      { ...question, context: { ...question.context, source: 'question_reply' } },
      { ...u, messageId: 'draft', context: { ...u.context, displayOnly: true } },
      {
        kind: 'task_receipt',
        messageId: 't',
        input: '显示',
        content: '任务输出',
        context: { ...u.context, source: 'termination', sourceTaskId: 'tool' }
      },
      answer
    )
    const plan = planCompaction(entries, 1000)!
    expect(plan.retainedUserMessages.map((u) => u.messageId)).toEqual([
      'feedback',
      'same',
      'answer'
    ])
    expect(plan.retainedUserMessages[0]).toEqual({
      messageId: 'feedback',
      content: '对应截图：/tmp/selected.png'
    })
    expect(plan.entries).toHaveLength(5)
  })
  it('does not compact a bare checkpoint with pending messages again', () => {
    const records = log(user('1', 'old'), answer, user('2', 'pending'), {
      kind: 'annotation',
      eventType: 'compaction_checkpoint',
      payload: {
        compactBlockId: 'c',
        throughSeq: 2,
        sourceMessageCount: 2,
        retainedUserMessages: [{ messageId: '1', content: 'old' }],
        summary: 'done'
      }
    })
    expect(planCompaction(records, 20)).toBeUndefined()
    expect(hasCompressibleCompactionHistory(records)).toBe(false)
  })
})

describe('toolsets at compaction', () => {
  const batch = (...names: string[]): ChatMessageLogEntry[] => [
    {
      kind: 'assistant',
      content: '',
      toolCalls: names.map((name) => ({ name, id: name, args: {} }))
    },
    ...names
      .reverse()
      .map((name) => ({
        kind: 'tool' as const,
        toolCallId: name,
        toolName: name,
        content: 'kb_search subagent',
        ok: true
      }))
  ]
  const loaded = ['skill-management', 'chat-history', 'kb-retrieval', 'subagent'] as const
  it('uses only the most recent complete batch, including parallel results out of order', () => {
    const entries = [
      ...batch('skill_list'),
      ...batch('kb_search', 'read_chat_history'),
      ...batch('list_agent').slice(0, 1)
    ]
    expect(retainToolsets(ctx, [...loaded], entries)).toEqual(['chat-history', 'kb-retrieval'])
    expect(retainToolsets(ctx, [...loaded], [...entries, ...batch('terminal_run')])).toEqual([])
  })
  it('retains successful loads and duplicate confirmations in original order, never unloaded or disallowed groups', () => {
    const entries = batch('load_toolset')
    const result = entries[1]
    if (result.kind !== 'tool') throw Error('missing result')
    result.displayInput = {
      loadingSuccessfulNames: ['chat-history', 'skill-management', 'computer-use']
    }
    expect(retainToolsets(ctx, [...loaded], entries)).toEqual(['skill-management', 'chat-history'])
    expect(retainToolsets({ ...ctx, isSubagent: true }, [...loaded], entries)).toEqual([])
    result.ok = false
    expect(retainToolsets(ctx, [...loaded], entries)).toEqual([])
  })
  it('drops computer use after disabling it even when used in the last complete batch', () => {
    const entries = batch('cua_run_code', 'kb_search')
    const active = {
      ...ctx,
      getToolPreferences: () => ({ allowAiComputerUse: true, imageGenerationEnabled: false })
    }
    expect(retainToolsets(active, ['computer-use', 'kb-retrieval'], entries)).toEqual([
      'computer-use',
      'kb-retrieval'
    ])
    expect(retainToolsets(ctx, ['computer-use', 'kb-retrieval'], entries)).toEqual(['kb-retrieval'])
  })
  it.each([
    'queued',
    'running',
    'waiting_approval',
    'blocked',
    'completed',
    'failed',
    'cancelled',
    'interrupted'
  ] as const)('checks live %s status independently of tool results', (status) => {
    const active = {
      ...ctx,
      listAgents: () => [{ agentId: '1', task: 'work', name: 'agent', status }]
    }
    const keep = ['queued', 'running', 'waiting_approval'].includes(status)
    expect(retainToolsets(active, [...loaded], batch('terminal_run'))).toEqual(
      keep ? ['subagent'] : []
    )
    expect(retainToolsets(active, [], batch('list_agent'))).toEqual([])
  })
})
