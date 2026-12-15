import { describe, expect, it } from 'vitest'
import {
  activityRows,
  type AssistantExecutionStatus
} from '../../../../src/shared/assistantExecutionSummary'
import { reduceAssistantProcessGroups } from '../../../harness/core/assistantProcessGroups'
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

  it('keeps one row per call, newest first, including consecutive computer actions', () => {
    const names = [
      'cua_get_api_reference',
      'cua_run_code',
      'file_read',
      'cua_run_code',
      'cua_run_code',
      'cua_run_code'
    ] as const
    const groups = names.map((toolName, i) => ({
      items: [
        {
          toolName,
          createdAt: i,
          status: 'completed' as AssistantExecutionStatus,
          completedText: [{ text: '查看窗口 ' + i }]
        }
      ]
    }))
    const rows = activityRows(groups.reverse())
    expect(rows.map(({ icon, item }) => [icon, item.createdAt])).toEqual([
      ['computer', 5],
      ['computer', 4],
      ['computer', 3],
      ['document', 2],
      ['computer', 1],
      ['computer', 0]
    ])
    expect(rows[0].item.completedText[0].text).toBe('查看窗口 5')
    expect(isActivityItemRunning(rows[0].item)).toBe(false)
    groups[0].items[0].status = 'running'
    expect(activityRows(groups)).toHaveLength(names.length)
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
