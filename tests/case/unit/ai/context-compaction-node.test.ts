import { describe, expect, it } from 'vitest'
import { createContextCompactionNode } from '../../../../src/main/services/ai/human/node/contextCompactionNode'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { createInitialHumanState } from '../../../../src/main/services/ai/human/state/schema'
import {
  COMPACTION_SYSTEM_PROMPT,
  wrapCompactionCheckpointContent
} from '../../../../src/main/services/ai/human/prompts/compaction'
import { projectBrainMessagesFromLog } from '../../../../src/main/services/ai/human/memory/brainMessageProjection'
import { projectMessageLogRecords } from '../../../../src/main/services/ai/human/memory/transcript'
import { estimateMessagesForContext } from '../../../../src/main/services/ai/human/memory/multimodal'
import { estimateToolTokens } from '../../../../src/main/services/ai/human/toolBudget'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import type {
  AiRunEvent,
  BrainContextBudgetSnapshot,
  ChatMessageLogEntry,
  ChatMessageLogRecord
} from '../../../../src/shared/types'

const createContext = (): AiRunContext => {
  const ctx: Partial<AiRunContext> = {
    platform: 'macos',
    runId: 'run-compaction-shape',
    partnerId: 'partner-compaction-shape',
    partnerName: '测试伙伴',
    workspaceRoots: ['/tmp/workspace-1'],
    runStartedAt: Date.now(),
    preference: 'default',
    executionPermission: 'review',
    referenceScope: {
      selectedReferences: [],
      attachments: []
    }
  }
  return ctx as AiRunContext
}

const logRecord = (
  seq: number,
  entry: ChatMessageLogEntry,
  runId = 'run-compaction-shape'
): ChatMessageLogRecord => ({
  id: `log-${seq}`,
  partnerId: 'partner-compaction-shape',
  runId,
  seq,
  entry,
  createdAt: seq
})

const userEntry = (content: string): Extract<ChatMessageLogEntry, { kind: 'user' }> => ({
  kind: 'user',
  content,
  input: content,
  context: { selectedReferences: [], attachments: [] }
})

const assistantEntry = (id: string, content: string): ChatMessageLogEntry => ({
  kind: 'assistant',
  content,
  toolCalls: [{ id, name: 'terminal_run', args: { command: 'cat report.txt' } }]
})

const toolEntry = (id: string, content: string): ChatMessageLogEntry => ({
  kind: 'tool',
  toolCallId: id,
  toolName: 'terminal_run',
  ok: true,
  content
})

const receipt = (id: string): ChatMessageLogEntry => ({
  kind: 'task_receipt',
  messageId: id,
  input: 'display ' + id,
  content: 'receipt ' + id,
  context: { source: 'subagent', sourceTaskId: id, attachments: [], selectedReferences: [] }
})

function harness(entries: ChatMessageLogEntry[]) {
  const records = entries.map((entry, i) => logRecord(i + 1, entry))
  const batches: ChatMessageLogEntry[][] = []
  const events: AiRunEvent[] = []
  const budgets: BrainContextBudgetSnapshot[] = []
  const prompts: Parameters<AiRunContext['chatText']>[0][] = []
  const cache = createHumanRuntimeCache()
  const ctx: AiRunContext = {
    ...createContext(),
    loadMessageLog: async () => [...records],
    appendMessageLog: async (batch) => {
      batches.push(batch)
      for (const entry of batch) records.push(logRecord(records.length + 1, entry))
    },
    recordContextBudget: (sample) => {
      budgets.push(sample)
    },
    listAgents: () => [],
    checkCancelled: () => undefined,
    chatText: async (req) => {
      prompts.push(req)
      return '交接 ' + prompts.length
    },
    sendEvent: (event) => {
      events.push(event)
    }
  }
  const node = createContextCompactionNode({ ctx, cache })
  const state = createInitialHumanState({ taskId: 'one', userInput: '当前输入' })
  state.execution.contextBudget = {
    evaluationId: 'pre',
    basis: 'initial',
    budgetTokens: 9000,
    contextWindowTokens: 8000,
    hasCompressibleHistory: true,
    usageAvailable: true
  }
  return { node, state, cache, ctx, records, batches, events, prompts, budgets }
}

describe('single-pass compaction', () => {
  it('protects the entire unprocessed input batch including receipts, and projects it exactly once', async () => {
    const h = harness([
      userEntry('原始要求'),
      assistantEntry('t', '上轮'),
      toolEntry('t', '最近结果'),
      receipt('a'),
      { ...userEntry('新问题'), messageId: 'new' },
      receipt('b'),
      { kind: 'terminal_sessions', content: 'active terminals' }
    ])
    h.ctx.userMessageId = 'b'
    const next = await h.node(h.state)
    expect(h.prompts).toHaveLength(1)
    expect(h.prompts[0].system).toBe(COMPACTION_SYSTEM_PROMPT)
    expect(h.prompts[0].user).toContain('最近结果')
    expect(h.prompts[0].user).not.toMatch(/新问题|receipt|active terminals/)
    expect(h.batches[0]).toMatchObject([
      {
        eventType: 'compaction_checkpoint',
        payload: {
          throughSeq: 3,
          retainedUserMessages: [{ messageId: 'log-1', content: '原始要求' }],
          summary: '交接 1'
        }
      }
    ])
    const expected = [
      '原始要求',
      wrapCompactionCheckpointContent('交接 1'),
      'receipt a',
      '新问题',
      'receipt b',
      'active terminals'
    ]
    expect(h.cache.messages!.slice(1).map((m) => m.content)).toEqual(expected)
    expect(
      projectMessageLogRecords(h.records, { includeUserEntries: true }).messages.map(
        (m) => m.content
      )
    ).toEqual(expected)
    expect(
      projectBrainMessagesFromLog({ records: h.records, ctx: h.ctx, state: next }).messages.map(
        (m) => m.content
      )
    ).toEqual(expected)
    expect(h.events.find((e) => e.type === 'context_compaction_completed')).toMatchObject({
      retainedUserCount: 1,
      pendingInputCount: 3
    })
    expect(h.budgets).toMatchObject([
      {
        basis: 'post_compaction',
        hasCompressibleHistory: false,
        budgetTokens: estimateMessagesForContext(h.cache.messages!) + estimateToolTokens(h.ctx, [])
      }
    ])
    await h.node(next)
    expect(h.prompts).toHaveLength(1)
  })
  it('includes old snapshots and the last checkpoint once, replaces the summary, and commits the toolset change atomically', async () => {
    const h = harness([
      userEntry('最初请求'),
      assistantEntry('1', '已执行'),
      toolEntry('1', '第一批结果')
    ])
    h.state.toolsets.loadedToolsetIds = ['scheduled-tasks', 'subagent']
    h.ctx.listAgents = () => [{ agentId: 'x', name: '分析', task: '核对', status: 'running' }]
    h.cache.toolsetTools['scheduled-tasks'] = []
    const first = await h.node(h.state)
    expect(h.cache.toolsetTools['scheduled-tasks']).toBeUndefined()
    expect(h.batches[0]).toMatchObject([
      { eventType: 'compaction_checkpoint' },
      { eventType: 'toolset_state_updated', payload: { loadedToolsetIds: ['subagent'] } }
    ])
    h.ctx.listAgents = () => []
    h.records.push(
      logRecord(6, receipt('done')),
      logRecord(7, { ...userEntry('修订'), messageId: 'update' }),
      logRecord(8, assistantEntry('2', '执行修订')),
      logRecord(9, toolEntry('2', '第二批结果'))
    )
    h.ctx.userMessageId = 'update'
    const next = await h.node(first)
    expect(next.toolsets.loadedToolsetIds).toEqual([])
    expect(h.prompts).toHaveLength(2)
    expect(h.prompts[1].user).toMatch(
      /最初请求.*交接 1.*\[task_receipt\] receipt done.*修订.*第二批结果/s
    )
    expect(h.prompts[1].user).not.toContain('第一批结果')
    expect(h.prompts[1].user.split('交接 1')).toHaveLength(2)
    const body = h.cache.messages!.slice(1).map((m) => m.content)
    expect(body).toEqual(['最初请求', '修订', wrapCompactionCheckpointContent('交接 2')])
    h.ctx.runStartedAt += 60000
    const resumed = projectBrainMessagesFromLog({ ctx: h.ctx, state: next, records: h.records })
    expect(resumed.messages.map((m) => m.content)).toEqual(body)
    h.ctx.userMessageId = 'next'
    const fresh = projectBrainMessagesFromLog({ ctx: h.ctx, state: next, records: h.records })
    expect(fresh.messages.slice(0, -1).map((m) => m.content)).toEqual(body)
    expect(fresh.messages.at(-1)?.content).toContain('当前输入')
  })
  it('does not summarize pending inputs, annotations or terminal state alone', async () => {
    const h = harness([
      userEntry('hello'),
      receipt('task'),
      { kind: 'terminal_sessions', content: 'none' }
    ])
    expect((await h.node(h.state)).execution.stage).toBe('context_budget')
    expect(h.prompts).toEqual([])
    expect(h.batches).toEqual([])
  })
  it.each(['blank', 'failure', 'cancel', 'write'] as const)(
    'keeps the original log and bindings on %s',
    async (mode) => {
      const h = harness([userEntry('约束'), assistantEntry('a', '动作'), toolEntry('a', '结果')])
      h.state.toolsets.loadedToolsetIds = ['skill-management']
      h.cache.toolsetTools['skill-management'] = []
      h.ctx.chatText = async () => {
        if (mode === 'failure') throw new Error('upstream')
        if (mode === 'cancel')
          h.ctx.checkCancelled = () => {
            throw new Error('cancelled')
          }
        return mode === 'blank' ? '  ' : '交接'
      }
      if (mode === 'write')
        h.ctx.appendMessageLog = async () => {
          throw new Error('write failed')
        }
      await expect(h.node(h.state)).rejects.toThrow()
      expect(h.batches).toEqual([])
      expect(h.records).toHaveLength(3)
      expect(h.cache.toolsetTools['skill-management']).toEqual([])
      expect(h.events.some((e) => e.type === 'context_compaction_completed')).toBe(false)
    }
  )
})
