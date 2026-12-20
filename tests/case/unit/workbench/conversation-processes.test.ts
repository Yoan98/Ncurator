import { describe, expect, it } from 'vitest'
import type { AiFileChangeRecord, ChatMessage } from '../../../../src/shared/types'
import {
  conversationProcessState,
  groupConversationChanges,
  indexTerminalTasks,
  projectConversationProcesses,
  resolveBackgroundTabs,
  type AssistantTurnViewModel
} from '../../../harness/core/partnerLiveTurns'

function message(
  id: string,
  role: ChatMessage['role'] = 'assistant',
  anchor?: number
): ChatMessage {
  return {
    id,
    role,
    partner_id: 'partner',
    conversationRunId: 'first',
    runId: id,
    timestamp: anchor ?? 0,
    content: id,
    processAnchor: anchor ? { runId: 'first', at: anchor } : undefined
  }
}

function turn(
  id: string,
  times: number[],
  overrides: Partial<AssistantTurnViewModel> = {}
): AssistantTurnViewModel {
  return {
    messageId: id,
    runId: id,
    startedAt: times[0] ?? 1,
    finishedAt: 90,
    status: 'completed',
    runFinished: true,
    streamingRole: 'answer',
    processThoughts: times.map((createdAt) => ({
      id: String(createdAt),
      createdAt,
      text: String(createdAt),
      sourceEventType: 'assistant_process_thought'
    })),
    processGroups: [],
    streamingMarkdown: '',
    finalAnswerMarkdown: '',
    artifacts: [],
    plan: [],
    waitingApproval: false,
    pendingApprovalItems: [],
    approvalReviews: [],
    ...overrides
  }
}

describe('conversation process projection', () => {
  it('keeps the same clock and only adjacent text across handoffs and consecutive inputs', () => {
    const messages = [
      message('original', 'user'),
      message('first'),
      message('a', 'user', 4),
      message('b', 'user', 5),
      message('second'),
      message('c', 'user', 7)
    ]
    messages[5].processAnchor = { runId: 'second', at: 7 }
    const turns = {
      first: turn('first', [1, 3], { finishedAt: 5, continuing: true }),
      second: turn('second', [6, 8, 9], { finalAnswerMarkdown: 'done' })
    }
    const result = projectConversationProcesses(messages, turns)
    const group = result.byMessage.get('first')!
    expect(group).toBe(result.byMessage.get('second'))
    expect(group).toMatchObject({
      firstId: 'first',
      lastId: 'second',
      startedAt: 1,
      finishedAt: 90
    })
    expect([...group.retained].map((item) => item.text)).toEqual(['3', '6', '8'])
    expect([...result.anchored]).toEqual(['a', 'b', 'c'])
    expect(result.inputs.get('first')?.map((item) => item.id)).toEqual(['a', 'b'])
  })

  it('does not finish at the handoff or let stale earlier state keep a terminal tail open', () => {
    const first = turn('first', [1], { continuing: true })
    const project = (tail?: AssistantTurnViewModel) =>
      projectConversationProcesses(
        tail ? [message('first'), message('second')] : [message('first')],
        tail ? { first, second: tail } : { first }
      ).byMessage.get('first')!
    expect(project().finishedAt).toBeUndefined()
    expect(project(turn('second', [], { runFinished: false })).finishedAt).toBeUndefined()
    first.runFinished = false
    for (const status of ['completed', 'failed', 'cancelled'] as const) {
      expect(project(turn('second', [], { status })).finishedAt).toBe(90)
    }
  })

  it('uses formal replies as context and never leaks text into an idle wake-up', () => {
    const messages = [
      message('first'),
      message('follow', 'user'),
      message('second'),
      { ...message('idle'), conversationRunId: 'idle' }
    ]
    const result = projectConversationProcesses(messages, {
      first: turn('first', [1], { finalAnswerMarkdown: 'first answer' }),
      second: turn('second', [4, 5]),
      idle: turn('idle', [6])
    })
    expect([...result.byMessage.get('first')!.retained].map((item) => item.text)).toEqual(['4'])
    expect(result.byMessage.get('idle')!.retained.size).toBe(0)
    expect(result.anchored.size).toBe(0)
  })

  it('anchors receipts once but only keeps context around real replies when folded', () => {
    const log: ChatMessage[] = [
      message('original', 'user'),
      message('first'),
      { ...message('task', 'user', 3), inputSource: 'subagent', pending: true },
      { ...message('answer', 'user', 5), inputSource: 'question_reply' },
      { ...message('terminated', 'user'), inputSource: 'termination' },
      { ...message('completed', 'user'), inputSource: 'subagent' },
      message('continued')
    ]
    const result = projectConversationProcesses(log, {
      first: turn('first', [1, 4, 6, 8]),
      continued: turn('continued', [10, 11])
    })
    expect([...result.anchored]).toEqual(['task', 'answer'])
    expect(result.inputs.get('first')?.map((item) => item.id)).toEqual(['task', 'answer'])
    expect([...result.byMessage.get('first')!.retained].map((item) => item.text)).toEqual([
      '4',
      '6'
    ])
    expect(log).toHaveLength(7)
  })

  it('folds an idle wake-up with the receiving run and a standalone termination with the owner', () => {
    const receipt = {
      ...message('report', 'user'),
      inputSource: 'subagent' as const,
      conversationRunId: 'wake',
      runId: 'wake'
    }
    const termination = {
      ...message('stop', 'user'),
      inputSource: 'termination' as const,
      inputTaskId: 'closed',
      conversationRunId: 'context-stop'
    }
    const owner = { ownerRunId: 'first' }
    const result = projectConversationProcesses(
      [message('first'), receipt, { ...message('wake'), conversationRunId: 'wake' }, termination],
      { first: turn('first', [1]), wake: turn('wake', [8]) },
      new Map([
        [
          'closed',
          {
            ...owner,
            id: 'closed',
            partnerId: 'partner',
            runId: 'first',
            kind: 'terminal',
            name: 'task',
            status: 'cancelled',
            createdAt: 1,
            messages: []
          }
        ]
      ])
    )
    expect([...result.anchored]).toEqual(['report', 'stop'])
    expect(result.inputs.get('first')).toEqual([termination])
    expect(result.inputs.get('wake')).toEqual([receipt])
    expect(result.receiptGroup(receipt, owner)).toBe(result.byMessage.get('wake'))
    const original = result.receiptGroup(termination, owner)!
    expect(original).toBe(result.byMessage.get('first'))
    expect(original.retained.size).toBe(0)
    expect(conversationProcessState(original, { 'first:running': true }).expanded).toBe(false)
    expect(conversationProcessState(original, { 'first:finished': true }).expanded).toBe(true)
    expect(result.receiptGroup(termination)).toBeUndefined()
  })

  it('keeps mixed wake-up inputs in log order and pending receipts after a formal answer', () => {
    const report = { ...message('a', 'user'), runId: 'first', inputSource: 'subagent' as const }
    const answer = {
      ...message('b', 'user'),
      runId: 'first',
      inputSource: 'question_reply' as const
    }
    const turns = { first: turn('first', [1], { finalAnswerMarkdown: 'done' }) }
    const batch = projectConversationProcesses([report, answer, message('first')], turns)
    expect(batch.anchored.size).toBe(0)
    expect(batch.receiptGroup(report)).toBe(batch.byMessage.get('first'))
    const pending = projectConversationProcesses(
      [message('first'), { ...report, pending: true }],
      turns
    )
    expect(pending.anchored.size).toBe(0)
    expect(pending.receiptGroup(report)).toBe(pending.byMessage.get('first'))
  })

  it('numbers only open unnamed terminals in tab order, even after closing and reopening', () => {
    const terminal = (id: string, description?: string) => ({
      id,
      description,
      partnerId: 'partner',
      runId: 'run',
      ownerRunId: 'run',
      kind: 'terminal' as const,
      name: '终端',
      status: 'running' as const,
      createdAt: 1,
      messages: []
    })
    const tab = (id: string) => ({
      id,
      title: id,
      kind: 'background_task' as const,
      state: { kind: 'background_task' as const, taskId: id, title: id }
    })
    const tasks = [
      terminal('hidden'),
      terminal('a'),
      terminal('b', '  '),
      terminal('service', ' 启动服务 '),
      terminal('other', '启动服务'),
      { ...terminal('agent'), kind: 'subagent' as const }
    ]
    const file = {
      id: 'file',
      title: 'file',
      kind: 'file' as const,
      state: { kind: 'file_launcher' as const, title: 'file' }
    }
    const tabs = [tab('service'), tab('b'), file, tab('agent'), tab('other'), tab('a')]
    const opened = resolveBackgroundTabs(tabs, tasks)
    expect([...opened.values()].map((item) => item.title)).toEqual([
      '启动服务',
      '终端 1',
      'agent',
      '启动服务',
      '终端 2'
    ])
    expect(opened.get('other')?.task.id).toBe('other')
    const remaining = tabs.filter((item) => item.id !== 'b')
    expect(resolveBackgroundTabs(remaining, tasks).get('a')?.title).toBe('终端 1')
    expect(resolveBackgroundTabs([...remaining, tab('b')], tasks).get('b')?.title).toBe('终端 2')
  })

  it('links only the originating run and call, even for identical commands', () => {
    const task = {
      id: 'one',
      partnerId: 'partner',
      ownerRunId: 'first',
      runId: 'first',
      toolCallId: 'call',
      kind: 'terminal' as const,
      name: 'terminal',
      status: 'cancelled' as const,
      createdAt: 1,
      messages: [{ id: 'request', kind: 'request' as const, text: 'pwd' }]
    }
    const index = indexTerminalTasks([
      task,
      { ...task, id: 'two', runId: 'second' },
      { ...task, id: 'other', toolCallId: 'other' },
      { ...task, id: 'legacy', toolCallId: undefined },
      { ...task, id: 'child', kind: 'subagent' }
    ])
    expect(index.get('first')?.get('call')).toBe(task)
    expect(index.get('first')?.size).toBe(2)
    expect(index.get('second')?.get('call')?.id).toBe('two')
  })

  it('skips tools and retains the first text after an anchored reply', () => {
    const result = projectConversationProcesses([message('first'), message('reply', 'user', 6)], {
      first: turn('first', [1, 3, 5, 7, 9])
    })
    expect([...result.byMessage.get('first')!.retained].map((item) => item.text)).toEqual([
      '5',
      '7'
    ])
  })

  it('keeps the latest review per file, scoped to its owner', () => {
    const record = (
      id: string,
      path: string,
      updatedAt: number,
      runId = 'first'
    ): AiFileChangeRecord => ({
      id,
      path,
      updatedAt,
      runId,
      createdAt: 1,
      partnerId: 'partner',
      status: 'applied',
      fileName: path,
      capability: 'text_file',
      operation: 'updated',
      changeCount: 1,
      insertCount: 1,
      deleteCount: 1
    })
    const grouped = groupConversationChanges([
      record('a2', 'a', 5),
      record('a1', 'a', 2),
      record('b', 'b', 3),
      record('c', 'a', 6, 'other')
    ])
    expect(grouped.get('first')?.map((item) => item.id)).toEqual(['a2', 'b'])
    expect(grouped.get('other')?.map((item) => item.id)).toEqual(['c'])
  })
})
