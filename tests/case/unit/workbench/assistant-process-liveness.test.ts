import { describe, expect, it } from 'vitest'
import {
  activityHeader,
  buildAssistantTimeline,
  reduceAssistantProcessGroups
} from '../../../harness/core/assistantProcessGroups'
import {
  isAssistantActivityToolGroup,
  isAssistantRunAlive,
  isBrainThinkingOpenInLog,
  resolveAssistantLiveTailOwner,
  isActivityItemRunning
} from '../../../../src/shared/assistantProcessLiveness'

describe('latest activity', () => {
  it('stops text shimmer on return, refusal and waiting', () => {
    expect(isActivityItemRunning({ status: 'running' })).toBe(true)
    expect(isActivityItemRunning({ status: 'running', terminalReviewState: 'reviewing' })).toBe(
      true
    )
    expect(
      isActivityItemRunning({ status: 'running', terminalReviewState: 'waiting_approval' })
    ).toBe(false)
    expect(isActivityItemRunning({ status: 'running', terminalReviewState: 'not_executed' })).toBe(
      false
    )
    expect(isActivityItemRunning({ status: 'completed' })).toBe(false)
    expect(isActivityItemRunning({ status: 'partial_failed' })).toBe(false)
    expect(isActivityItemRunning({ status: 'failed' })).toBe(false)
    expect(isActivityItemRunning()).toBe(false)
  })

  it('summarizes consecutive calls without leaking arguments or marking skipped commands as executed', () => {
    let groups: Parameters<typeof buildAssistantTimeline>[0]['groups'] = []
    for (let i = 0; i < 3; i++) {
      groups = reduceAssistantProcessGroups(groups, {
        type: 'assistant_process_item_started',
        runId: 'run',
        groupId: 'g' + i,
        itemId: 'c' + i,
        createdAt: i + 1,
        display: { kind: 'tool', toolName: 'terminal_run', input: { command: 'pwd' } }
      })
    }
    const [entry] = buildAssistantTimeline({ groups, messageId: 'msg', thoughts: [] })
    if (entry.kind !== 'activity') throw Error('expected terminal activity')
    const header = () => activityHeader(entry, undefined, [], false)
    expect(header()).toMatchObject({ text: '正在执行终端命令', animate: true, shimmer: true })
    const items = entry.rows.flatMap((row) => (row.kind === 'tool' ? [row.item] : []))
    items[0].terminalReviewState = 'reviewing'
    expect(header().text).toBe('正在审核终端命令')
    items[0].terminalReviewState = 'not_executed'
    items[1].status = 'failed'
    items[2].status = 'completed'
    expect(header()).toMatchObject({ text: '已执行 1 条终端命令', animate: false, shimmer: false })
    items[2].status = 'failed'
    expect(header().text).toBe('命令未执行')
    const executed = new Map([
      [
        items[1].id,
        {
          id: 'terminal',
          partnerId: 'partner',
          runId: 'run',
          ownerRunId: 'run',
          kind: 'terminal' as const,
          name: '终端',
          status: 'failed' as const,
          createdAt: 1,
          messages: []
        }
      ]
    ])
    expect(activityHeader(entry, undefined, [], false, executed).text).toBe('已执行 1 条终端命令')
    for (const item of items) item.terminalReviewState = 'not_executed'
    expect(header().text).toBe('命令未执行')
  })

  it('keeps tied calls in issue order, with one row per action even after late results', () => {
    let groups: Parameters<typeof buildAssistantTimeline>[0]['groups'] = []
    for (const [index, toolName] of [
      'cua_run_code',
      'cua_run_code',
      'read_image',
      'read_image',
      'terminal_run',
      'update_plan',
      'web_search',
      'browser_use',
      'web_search',
      'file_read',
      'file_edit'
    ].entries()) {
      groups = reduceAssistantProcessGroups(groups, {
        type: 'assistant_process_item_started',
        runId: 'run',
        groupId: 'group-' + index,
        display: { kind: 'tool', toolName, input: {} },
        itemId: 'item-' + index,
        createdAt: 1
      })
    }
    groups = reduceAssistantProcessGroups(groups, {
      type: 'assistant_process_item_completed',
      runId: 'run',
      groupId: 'group-2',
      itemId: 'item-2',
      completedAt: 12
    })
    const timeline = buildAssistantTimeline({ messageId: 'msg', groups, thoughts: [] })
    expect(
      timeline.map(
        (entry) => entry.kind === 'activity' && [entry.category, ...entry.rows.map((r) => r.id)]
      )
    ).toEqual([
      ['computer-use', 'item-0', 'item-1'],
      ['read_image', 'item-2', 'item-3'],
      ['terminal', 'item-4'],
      ['update_plan', 'item-5'],
      ['web_search', 'item-6'],
      ['browser_use', 'item-7'],
      ['web_search', 'item-8'],
      ['text-file', 'item-9', 'item-10']
    ])
  })

  it('keeps dispatch, commands, receipts and real input in chronological groups', () => {
    const groups = reduceAssistantProcessGroups([], {
      type: 'assistant_process_item_started',
      runId: 'run',
      groupId: 'terminal',
      itemId: 'cmd',
      display: { kind: 'tool', toolName: 'terminal_run', input: {} },
      createdAt: 2
    })
    const child = {
      id: 'child',
      childRunId: 'child',
      agentId: 'a',
      toolCallId: 'delegate',
      name: '声音检查',
      task: 'check',
      status: 'completed' as const
    }
    const input = {
      id: 'reply',
      role: 'user' as const,
      partner_id: 'p',
      timestamp: 6,
      content: '继续'
    }
    const timeline = buildAssistantTimeline({
      messageId: 'msg',
      thoughts: [],
      groups: [
        ...groups,
        { ...groups[0], id: 'delegate', createdAt: 1, items: [], subagents: [child] }
      ],
      inserts: [
        {
          ...input,
          id: 'result',
          inputSource: 'subagent',
          inputTaskId: 'child',
          processAnchor: { runId: 'run', at: 3 }
        },
        input,
        { ...input, id: 'stop', inputSource: 'termination', inputTaskId: 'terminal', timestamp: 7 }
      ]
    })
    expect(
      timeline.map((e) => (e.kind === 'activity' ? e.rows.map((r) => r.kind) : e.kind))
    ).toEqual([['child'], ['tool'], ['receipt'], 'input', ['receipt']])
    const dispatch = timeline[0]
    if (dispatch.kind !== 'activity') throw Error('expected dispatch')
    expect(activityHeader(dispatch, undefined, [], false)).toMatchObject({
      glyph: 'people',
      text: '派发了 1 个小伙伴',
      animate: false
    })
    const row = dispatch.rows[0]
    if (row.kind !== 'child') throw Error('expected helper')
    row.child.status = 'running'
    expect(activityHeader(dispatch, undefined, [], false).animate).toBe(true)
  })
})

describe('isAssistantRunAlive', () => {
  it('is alive while the run is still producing', () => {
    expect(isAssistantRunAlive({ status: 'running' })).toBe(true)
  })

  it.each([
    ['completed', { status: 'completed' as const }],
    ['finished', { status: 'completed' as const, runFinished: true }],
    ['failed', { status: 'failed' as const, runFinished: true }],
    ['cancelled', { status: 'cancelled' as const, runFinished: true }],
    ['waiting for approval', { status: 'running' as const, waitingApproval: true }],
    ['waiting for answer', { status: 'running' as const, waitingInteraction: true }]
  ])('stops when %s', (_label, input) => {
    expect(isAssistantRunAlive(input)).toBe(false)
  })
})

describe('resolveAssistantLiveTailOwner', () => {
  const base = {
    runAlive: true,
    hasFinalAnswer: false,
    hasStreamingThought: false
  }

  it('stops everything once the run is no longer alive', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        runAlive: false,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('none')
  })

  it('puts the dot on the final answer first', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        hasFinalAnswer: true,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('answer')
  })

  it('puts the dot on the streaming thought, not on the older thought row', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        hasStreamingThought: true,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('thought')
  })

  it('keeps the dot on the last finalized thought while the run waits for the next step', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'decision' }
      })
    ).toBe('thought')
  })

  it('keeps the last icon live between calls and hands off to text or an inserted message', () => {
    const activity = { ...base, lastEntry: { kind: 'activity' as const } }
    expect(resolveAssistantLiveTailOwner({ ...activity, hasStreamingThought: true })).toBe(
      'thought'
    )
    expect(resolveAssistantLiveTailOwner({ ...activity, hasFinalAnswer: true })).toBe('answer')
    expect(resolveAssistantLiveTailOwner({ ...activity, runAlive: false })).toBe('none')
    expect(resolveAssistantLiveTailOwner({ ...activity, lastEntry: { kind: 'input' } })).toBe(
      'placeholder'
    )
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'activity' }
      })
    ).toBe('activity')
  })

  it('leaves self-animated rows alone', () => {
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'group', selfAnimated: true }
      })
    ).toBe('none')
  })

  it('falls back to the placeholder dot when nothing can host it', () => {
    expect(resolveAssistantLiveTailOwner(base)).toBe('placeholder')
    expect(
      resolveAssistantLiveTailOwner({
        ...base,
        lastEntry: { kind: 'group', selfAnimated: false }
      })
    ).toBe('placeholder')
  })
})

describe('isBrainThinkingOpenInLog', () => {
  it('returns true when thinking_started is open and run is active', () => {
    const records = [{ entry: { kind: 'annotation', eventType: 'thinking_started' } }]
    expect(isBrainThinkingOpenInLog(records, false)).toBe(true)
  })

  it('returns false after thinking_completed', () => {
    const records = [
      { entry: { kind: 'annotation', eventType: 'thinking_started' } },
      { entry: { kind: 'annotation', eventType: 'thinking_completed' } }
    ]
    expect(isBrainThinkingOpenInLog(records, false)).toBe(false)
  })

  it('returns false when runFinished is true even with unclosed thinking_started', () => {
    const records = [{ entry: { kind: 'annotation', eventType: 'thinking_started' } }]
    expect(isBrainThinkingOpenInLog(records, true)).toBe(false)
  })
})

describe('activity grouping after toolset naming', () => {
  it.each(['load_skill', 'load_toolset', 'file_read'])(
    'groups production %s events into Activity',
    (toolName) => {
      const groups = reduceAssistantProcessGroups([], {
        type: 'assistant_process_group_started',
        runId: 'run-activity',
        groupId: 'group-tool',
        kind: 'toolset',
        display: { kind: 'tool', toolName, input: {} },
        createdAt: 1
      })
      expect(groups).toHaveLength(1)
      expect(isAssistantActivityToolGroup(groups[0])).toBe(true)
      expect(isAssistantActivityToolGroup({ ...groups[0], sourceEventType: 'thinking' })).toBe(
        false
      )
    }
  )
})
