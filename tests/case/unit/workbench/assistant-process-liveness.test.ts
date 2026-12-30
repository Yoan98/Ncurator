import { describe, expect, it } from 'vitest'
import {
  isAssistantActivityToolGroup,
  isAssistantRunAlive,
  isBrainThinkingOpenInLog,
  resolveAssistantLiveTailOwner
} from '../../../../src/shared/assistantProcessLiveness'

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

describe('isAssistantActivityToolGroup', () => {
  it.each(['load_toolset', 'file_write'])(
    'treats production %s groups as Activity',
    (toolName) => {
      const group = {
        id: 'g',
        kind: 'toolset' as const,
        toolsetKey: 'generic',
        iconKind: 'default' as const,
        status: 'running' as const,
        runningText: [],
        completedText: [],
        failedText: [],
        partialFailedText: [],
        createdAt: 1,
        sourceEventType: 'assistant_process_group_started',
        items: [],
        toolCallIds: [],
        display: { kind: 'tool' as const, toolName, input: {} }
      }
      expect(isAssistantActivityToolGroup(group as never)).toBe(true)
      expect(
        isAssistantActivityToolGroup({ ...group, sourceEventType: 'thinking' } as never)
      ).toBe(false)
    }
  )
})
