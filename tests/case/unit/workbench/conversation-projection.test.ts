import { describe, expect, it } from 'vitest'
import { projectAiConversationMessages } from '../../../../src/shared/workbench/conversationProjection'
import { buildConversationOutline } from '../../../../src/shared/workbench/conversationOutline'
import type {
  AiRunRecord,
  ChatMessageContentNode,
  ChatMessageLogRecord,
  SelectedReference
} from '../../../../src/shared/types'

const buildRun = (input: Partial<AiRunRecord> & { id: string }): AiRunRecord => ({
  id: input.id,
  partnerId: input.partnerId || 'partner-1',
  userMessageId: input.userMessageId || `${input.id}-user`,
  assistantMessageId: input.assistantMessageId || `${input.id}-assistant`,
  status: input.status || 'completed',
  input: input.input || `input-${input.id}`,
  partialAnswer: input.partialAnswer || input.finalAnswer || 'answer',
  finalAnswer: input.finalAnswer || 'answer',
  createdAt: input.createdAt || 10,
  updatedAt: input.updatedAt || 11,
  finishedAt: input.finishedAt || 11,
  ...input
})

const buildLogRecord = (input: {
  runId: string
  seq: number
  entry: ChatMessageLogRecord['entry']
  createdAt?: number
}): ChatMessageLogRecord => ({
  id: `${input.runId}-${input.seq}`,
  partnerId: 'partner-1',
  runId: input.runId,
  seq: input.seq,
  entry: input.entry,
  createdAt: input.createdAt ?? input.seq
})

describe('conversationProjection', () => {
  it('keeps finished run time independent of delivery and excludes active runs', () => {
    const messages = projectAiConversationMessages({
      partnerId: 'partner-1',
      records: [],
      runs: [
        buildRun({ id: 'done', createdAt: 100, finishedAt: 72100 }),
        buildRun({ id: 'active', status: 'running', createdAt: 73000, finishedAt: undefined })
      ]
    })
    expect(messages.find((m) => m.id === 'done-assistant')?.runDurationMs).toBe(72000)
    expect(messages.find((m) => m.id === 'active-assistant')).not.toHaveProperty('runDurationMs')
  })

  it('replays persisted timing, follow-up order and attachments together (WB-COMPOSER-016-AC3)', () => {
    const run = buildRun({ id: 'task', createdAt: 1000, finishedAt: 43000, finalAnswer: '完成' })
    const attachment = {
      id: 'file',
      name: 'notes.txt',
      path: 'notes.txt',
      status: 'ready',
      kind: 'file'
    }
    const input = (seq: number, messageId: string) =>
      buildLogRecord({
        runId: run.id,
        seq,
        createdAt: 1000 + seq,
        entry: {
          kind: 'user',
          messageId,
          input: messageId,
          content: messageId,
          context: { selectedReferences: [], attachments: seq === 2 ? [attachment] : [] }
        }
      })
    const records = [
      buildLogRecord({
        runId: run.id,
        seq: 3,
        createdAt: 3000,
        entry: { kind: 'assistant', content: '完成', toolCalls: [] }
      }),
      input(2, 'follow-up'),
      input(1, run.userMessageId)
    ]
    const messages = projectAiConversationMessages({
      partnerId: run.partnerId,
      runs: [run],
      records
    })
    expect(messages.map((item) => item.id)).toEqual([
      run.userMessageId,
      'follow-up',
      run.assistantMessageId
    ])
    expect(messages[1].attachments).toEqual([attachment])
    expect(messages[2]).toMatchObject({ content: '完成', timestamp: 3000, runDurationMs: 42000 })
  })

  it('previews the last visible progress in a historical turn with no final answer', () => {
    const run = buildRun({
      id: 'continued',
      status: 'continued',
      finalAnswer: undefined,
      partialAnswer: ''
    })
    const entries: ChatMessageLogRecord['entry'][] = [
      { kind: 'annotation', eventType: 'thinking_started', payload: {} },
      {
        kind: 'assistant',
        content: '我先确认代码。',
        toolCalls: [{ id: 'check', name: 'terminal_run', args: {} }]
      },
      { kind: 'annotation', eventType: 'thinking_completed', payload: {} },
      { kind: 'annotation', eventType: 'thinking_started', payload: {} },
      {
        kind: 'assistant',
        content: '我用浏览器测量松手时的帧序列。',
        toolCalls: [{ id: 'measure', name: 'terminal_run', args: {} }]
      },
      { kind: 'annotation', eventType: 'thinking_completed', payload: {} },
      { kind: 'annotation', eventType: 'thinking_started', payload: {} },
      {
        kind: 'assistant',
        content: ' ',
        toolCalls: [{ id: 'reading', name: 'terminal_run', args: {} }]
      },
      { kind: 'annotation', eventType: 'thinking_completed', payload: {} }
    ]
    const records = entries.map((entry, index) =>
      buildLogRecord({ runId: run.id, seq: index + 1, entry })
    )
    const projectOutline = () =>
      buildConversationOutline({
        dayStart: null,
        messages: projectAiConversationMessages({ partnerId: run.partnerId, runs: [run], records })
      })

    expect(projectOutline()).toEqual([
      expect.objectContaining({ id: run.userMessageId, snippet: '我用浏览器测量松手时的帧序列。' })
    ])

    records.push(
      buildLogRecord({
        runId: run.id,
        seq: records.length + 1,
        entry: { kind: 'assistant', content: '已修复松手时的卡顿。', toolCalls: [] }
      })
    )
    expect(projectOutline()).toEqual([
      expect.objectContaining({ id: run.userMessageId, snippet: '已修复松手时的卡顿。' })
    ])
  })

  it('projects user and delivery assistant per run from log and run metadata', () => {
    const runs = [
      buildRun({
        id: 'run-1',
        userMessageId: 'user-1',
        assistantMessageId: 'assistant-1',
        input: 'hello',
        finalAnswer: 'world'
      })
    ]
    const records = [
      buildLogRecord({
        runId: 'run-1',
        seq: 1,
        entry: {
          kind: 'user',
          content: 'hello',
          input: 'hello',
          context: { selectedReferences: [], attachments: [] }
        }
      }),
      buildLogRecord({
        runId: 'run-1',
        seq: 2,
        entry: {
          kind: 'assistant',
          content: 'thinking',
          toolCalls: [{ id: 'tool-1', name: 'grep', arguments: '{}' }]
        }
      }),
      buildLogRecord({
        runId: 'run-1',
        seq: 3,
        entry: { kind: 'assistant', content: 'world', toolCalls: [] }
      })
    ]

    const messages = projectAiConversationMessages({
      partnerId: 'partner-1',
      records,
      runs
    })

    expect(messages.map((message) => message.id)).toEqual(['user-1', 'assistant-1'])
    expect(messages[0]).toMatchObject({ role: 'user', content: 'hello' })
    expect(messages[1]).toMatchObject({ role: 'assistant', content: 'world' })
  })

  it('restores structured content nodes from user log context', () => {
    const reference: SelectedReference = {
      kind: 'file',
      name: 'brief.docx',
      absolutePath: '/tmp/brief.docx'
    }
    const contentNodes: ChatMessageContentNode[] = [
      { kind: 'text', text: 'Summarize this' },
      { kind: 'reference', reference }
    ]
    const messages = projectAiConversationMessages({
      partnerId: 'partner-1',
      runs: [buildRun({ id: 'run-content-nodes', userMessageId: 'user-content-nodes' })],
      records: [
        buildLogRecord({
          runId: 'run-content-nodes',
          seq: 1,
          entry: {
            kind: 'user',
            content: 'Summarize this',
            input: 'Summarize this',
            context: { selectedReferences: [reference], attachments: [], contentNodes }
          }
        })
      ]
    })

    expect(messages[0]?.contentNodes).toEqual(contentNodes)
  })

  it('uses run.input for the bubble and ignores compaction checkpoints', () => {
    const runs = [
      buildRun({
        id: 'run-1',
        userMessageId: 'user-1',
        assistantMessageId: 'assistant-1',
        input: '写周报',
        finalAnswer: '已写好'
      })
    ]
    const records = [
      buildLogRecord({
        runId: 'run-1',
        seq: 1,
        entry: {
          kind: 'user',
          content: '<user_context>写周报</user_context>',
          input: '写周报',
          context: { selectedReferences: [], attachments: [] }
        }
      }),
      buildLogRecord({
        runId: 'run-1',
        seq: 2,
        entry: {
          kind: 'annotation',
          eventType: 'compaction_checkpoint',
          payload: {
            retainedUserMessages: [],
            compactBlockId: 'checkpoint-1',
            throughSeq: 1,
            sourceMessageCount: 1,
            summary: '当前交付：- 已写周报'
          }
        }
      }),
      buildLogRecord({
        runId: 'run-1',
        seq: 3,
        entry: { kind: 'assistant', content: '已写好', toolCalls: [] }
      })
    ]

    const messages = projectAiConversationMessages({
      partnerId: 'partner-1',
      records,
      runs
    })

    expect(messages.map((message) => message.id)).toEqual(['user-1', 'assistant-1'])
    expect(messages[0]).toMatchObject({ role: 'user', content: '写周报' })
    expect(messages[0]?.content).not.toContain('<user_context>')
    expect(messages[0]?.content).not.toContain('<memory>')
  })

  it('shows active assistant bubble while run is still running', () => {
    const runs = [
      buildRun({
        id: 'run-1',
        status: 'running',
        partialAnswer: '',
        finalAnswer: undefined,
        finishedAt: undefined
      })
    ]

    const messages = projectAiConversationMessages({
      partnerId: 'partner-1',
      records: [],
      runs
    })

    expect(messages).toHaveLength(2)
    expect(messages[1]).toMatchObject({ role: 'assistant', content: '' })
  })

  it('orders a continued assistant process immediately after its projected user message', () => {
    const messages = projectAiConversationMessages({
      partnerId: 'partner-1',
      runs: [
        buildRun({
          id: 'run-continued',
          userMessageId: 'continued-user',
          assistantMessageId: 'continued-assistant',
          status: 'continued',
          input: '继续查财报',
          createdAt: 10,
          updatedAt: 200,
          finishedAt: 200,
          partialAnswer: '',
          finalAnswer: undefined
        })
      ],
      records: [
        buildLogRecord({
          runId: 'run-continued',
          seq: 1,
          createdAt: 100,
          entry: {
            kind: 'user',
            messageId: 'continued-user',
            content: '继续查财报',
            input: '继续查财报',
            context: { selectedReferences: [], attachments: [] }
          }
        })
      ]
    })
    const ordered = [...messages].sort((left, right) => left.timestamp - right.timestamp)

    expect(ordered.map((message) => message.id)).toEqual(['continued-user', 'continued-assistant'])
    expect(ordered[1]?.timestamp).toBe(ordered[0]!.timestamp + 1)
  })

  it('keeps pending messages after active assistant activity in FIFO order', () => {
    const runs = [
      buildRun({
        id: 'run-1',
        status: 'running',
        createdAt: 10,
        updatedAt: 100,
        partialAnswer: '',
        finalAnswer: undefined,
        finishedAt: undefined,
        pendingMessages: [
          {
            id: 'queued-1',
            input: 'first queued',
            preference: 'default',
            executionPermission: 'review',
            mainModel: { configId: 'config-1', modelName: 'model-1' },
            selectedReferences: [],
            attachments: [],
            workspaceRoots: [],
            createdAt: 12
          },
          {
            id: 'queued-2',
            input: 'second queued',
            preference: 'default',
            executionPermission: 'review',
            mainModel: { configId: 'config-1', modelName: 'model-1' },
            selectedReferences: [],
            attachments: [],
            workspaceRoots: [],
            createdAt: 13
          }
        ]
      })
    ]
    const messages = projectAiConversationMessages({
      partnerId: 'partner-1',
      records: [],
      runs
    })
    const ordered = [...messages].sort((left, right) => left.timestamp - right.timestamp)

    expect(ordered.map((message) => message.id)).toEqual([
      'run-1-user',
      'run-1-assistant',
      'queued-1',
      'queued-2'
    ])
    expect(ordered.slice(2)).toMatchObject([
      { role: 'user', content: 'first queued', pending: true },
      { role: 'user', content: 'second queued', pending: true }
    ])
  })
})
