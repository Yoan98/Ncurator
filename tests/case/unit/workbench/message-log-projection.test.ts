import { describe, expect, it } from 'vitest'
import { reduceAssistantProcessGroups } from '../../../harness/core/assistantProcessGroups'
import {
  projectRemoteProcess,
  applyQuestionInteractionResult,
  projectProcessGroups
} from '../../../harness/core/messageLogProjection'
import type { AiRunEvent, ChatMessageLogRecord } from '../../../../src/shared/types'

it('renders desktop activity and thoughts remotely without forwarding tool payloads', () => {
  const rows = projectRemoteProcess({
    run: { id: 'run', assistantMessageId: 'reply', status: 'completed' },
    messageLogRecords: [
      {
        id: 'start',
        partnerId: 'partner',
        runId: 'run',
        seq: 0,
        createdAt: 9,
        entry: { kind: 'annotation', eventType: 'thinking_started', payload: {} }
      },
      {
        id: 'thought',
        partnerId: 'partner',
        runId: 'run',
        seq: 1,
        createdAt: 10,
        entry: {
          kind: 'assistant',
          content: '检查图片',
          toolCalls: [{ id: 'picture', name: 'read_image', args: { paths: ['a.png'] } }]
        }
      },
      {
        id: 'tool',
        partnerId: 'partner',
        runId: 'run',
        seq: 2,
        createdAt: 21,
        entry: {
          kind: 'tool',
          toolCallId: 'picture',
          toolName: 'read_image',
          ok: true,
          content: 'private-image-payload'
        }
      }
    ]
  })
  expect(rows).toContainEqual(
    expect.objectContaining({ kind: 'activity', state: 'done', title: expect.any(String), rows: [expect.objectContaining({ id: 'picture', glyph:'photo', state:'completed' })] })
  )
  expect(rows).toContainEqual(expect.objectContaining({ kind: 'text', title: '检查图片' }))
  expect(JSON.stringify(rows)).not.toContain('private-image-payload')
})

it('restores the original order of simultaneous calls including plan updates', () => {
  const { processGroups } = projectProcessGroups({
    runId: 'parallel',
    records: [
      {
        seq: 1,
        createdAt: 10,
        entry: {
          kind: 'assistant',
          content: '检查',
          toolCalls: [
            { id: 'first', name: 'read_image', args: { paths: ['a.png'] } },
            { id: 'second', name: 'terminal_run', args: { command: 'pwd' } },
            { id: 'last', name: 'update_plan', args: { plan: [] } }
          ]
        }
      },
      {
        seq: 2,
        createdAt: 15,
        entry: {
          kind: 'tool',
          toolCallId: 'last',
          toolName: 'update_plan',
          ok: true,
          content: 'ok'
        }
      },
      {
        seq: 3,
        createdAt: 24,
        entry: {
          kind: 'tool',
          toolCallId: 'second',
          toolName: 'terminal_run',
          ok: true,
          content: 'ok'
        }
      },
      {
        seq: 4,
        createdAt: 25,
        entry: {
          kind: 'tool',
          toolCallId: 'first',
          toolName: 'read_image',
          ok: true,
          content: 'ok'
        }
      }
    ]
  })
  expect(processGroups.flatMap((g) => g.items.map((item) => item.id))).toEqual([
    'first',
    'second',
    'last'
  ])
})

describe('message log question projection', () => {
  it.each([false, true])('projects answers with display input (%s)', (hasDisplayInput) => {
    const runId = 'run-question-projection'
    const questions = [
      {
        id: 'accent',
        question: '使用什么主色？',
        options: [
          { id: 'blue', label: '蓝色' },
          { id: 'green', label: '绿色' }
        ]
      },
      {
        id: 'scope',
        question: '覆盖哪些来源？',
        options: [
          { id: 'local', label: '本地资料' },
          { id: 'web', label: '网页资料' }
        ],
        multiSelect: true
      },
      {
        id: 'format',
        question: '交付什么形式？',
        options: [{ id: 'brief', label: '简要说明' }]
      }
    ]
    const records: ChatMessageLogRecord[] = [
      {
        id: 'thinking-started',
        partnerId: 'partner',
        runId,
        seq: 0,
        createdAt: 0,
        entry: {
          kind: 'annotation',
          eventType: 'thinking_started',
          payload: {}
        }
      },
      {
        id: 'assistant-1',
        partnerId: 'partner',
        runId,
        seq: 1,
        createdAt: 1,
        entry: {
          kind: 'assistant',
          content: '需要确认几个会影响结果的问题。',
          toolCalls: [
            {
              id: 'question-call',
              name: 'ask_user_question',
              args: {
                questions: hasDisplayInput
                  ? questions.map(({ question, multiSelect, options }) => ({
                      question,
                      ...(multiSelect ? { multiSelect } : {}),
                      options: options.map(({ label }) => ({ label }))
                    }))
                  : questions
              }
            }
          ]
        }
      },
      {
        id: 'tool-1',
        partnerId: 'partner',
        runId,
        seq: 2,
        createdAt: 2,
        entry: {
          kind: 'tool',
          toolCallId: 'question-call',
          toolName: 'ask_user_question',
          ok: true,
          ...(hasDisplayInput && { displayInput: { questions } }),
          content: 'The user answered the clarification questions.'
        }
      },
      {
        id: 'resolved-1',
        partnerId: 'partner',
        runId,
        seq: 3,
        createdAt: 3,
        entry: {
          kind: 'annotation',
          eventType: 'human_interaction_resolved',
          payload: {
            interactionId: 'interaction-1',
            kind: 'question',
            result: {
              answers: [
                { questionId: 'accent', selectedOptionIds: [], userText: '蓝绿色' },
                {
                  questionId: 'scope',
                  selectedOptionIds: ['local'],
                  userText: '不要引用外部网页'
                },
                { questionId: 'format', selectedOptionIds: ['brief'] }
              ]
            }
          }
        }
      }
    ]

    const projection = projectProcessGroups({ runId, records, runFinished: true })
    const item = projection.processGroups
      .flatMap((group) => group.items)
      .find((candidate) => candidate.id === 'question-call')

    expect(item?.interaction?.questions).toHaveLength(3)
    expect(item?.interaction?.questions[1]?.options[0]?.label).toBe('本地资料')
    expect(item?.interaction?.answers).toEqual([
      { questionId: 'accent', selectedOptionIds: [], userText: '蓝绿色' },
      { questionId: 'scope', selectedOptionIds: ['local'], userText: '不要引用外部网页' },
      { questionId: 'format', selectedOptionIds: ['brief'] }
    ])
  })

  it('attaches answers to the live activity when the resolved event arrives', () => {
    const runId = 'run-question-live'
    const requiredEvent: AiRunEvent = {
      type: 'human_interaction_required',
      runId,
      taskId: runId,
      interactionId: 'interaction-1',
      interaction: {
        kind: 'question',
        interactionId: 'interaction-1',
        toolCallId: 'question-call',
        questions: [
          {
            id: 'style',
            question: '选择风格',
            options: [{ id: 'minimal', label: '极简' }]
          }
        ]
      },
      createdAt: 1
    }
    const groups = reduceAssistantProcessGroups([], requiredEvent)
    const event: AiRunEvent = {
      type: 'human_interaction_resolved',
      runId,
      taskId: runId,
      interactionId: 'interaction-1',
      kind: 'question',
      result: {
        answers: [{ questionId: 'style', selectedOptionIds: [], userText: '深绿色和白色' }]
      },
      resolvedAt: 3
    }
    const updated = applyQuestionInteractionResult(groups, event)
    const item = updated.flatMap((group) => group.items)[0]
    expect(item?.interaction?.answers).toEqual([
      { questionId: 'style', selectedOptionIds: [], userText: '深绿色和白色' }
    ])
  })

  it('keeps answers when the tool activity is re-emitted after resolution', () => {
    const runId = 'run-question-reemit'
    const requiredEvent: AiRunEvent = {
      type: 'human_interaction_required',
      runId,
      taskId: runId,
      interactionId: 'interaction-1',
      interaction: {
        kind: 'question',
        interactionId: 'interaction-1',
        toolCallId: 'question-call',
        questions: [
          {
            id: 'style',
            question: '选择风格',
            options: [{ id: 'minimal', label: '极简' }]
          }
        ]
      },
      createdAt: 1
    }
    let groups = reduceAssistantProcessGroups([], requiredEvent)
    groups = applyQuestionInteractionResult(groups, {
      type: 'human_interaction_resolved',
      runId,
      taskId: runId,
      interactionId: 'interaction-1',
      kind: 'question',
      result: {
        answers: [{ questionId: 'style', selectedOptionIds: [], userText: '深绿色和白色' }]
      },
      resolvedAt: 2
    })

    const display = {
      kind: 'tool' as const,
      toolName: 'ask_user_question',
      input: { questions: requiredEvent.interaction.questions }
    }
    groups = reduceAssistantProcessGroups(groups, {
      type: 'assistant_process_item_started',
      runId,
      groupId: `${runId}:tool:question-call`,
      itemId: 'question-call',
      display,
      createdAt: 3
    })
    groups = reduceAssistantProcessGroups(groups, {
      type: 'assistant_process_item_completed',
      runId,
      groupId: `${runId}:tool:question-call`,
      itemId: 'question-call',
      completedAt: 4
    })

    const item = groups.flatMap((group) => group.items)[0]
    expect(item?.interaction?.answers).toEqual([
      { questionId: 'style', selectedOptionIds: [], userText: '深绿色和白色' }
    ])
  })
})

it('restores a pending computer call once across several grants and replaces it on return', () => {
  const request = {
    itemId: 'grant',
    toolName: 'cua_run_code',
    originToolCallId: 'call',
    computerUse: { kind: 'systemInput' as const },
    order: 0,
    reason: '',
    command: '',
    description: '保存'
  }
  const records: Parameters<typeof projectProcessGroups>[0]['records'] = [
    {
      seq: 1,
      createdAt: 10,
      entry: {
        kind: 'assistant',
        content: '',
        toolCalls: [{ name: 'cua_run_code', id: 'call', args: { description: '保存' } }]
      }
    },
    ...['first', 'second'].map((batchId, index) => ({
      seq: index + 2,
      createdAt: index + 12,
      entry: {
        kind: 'annotation' as const,
        eventType: 'approval_requested' as const,
        payload: { batchId, taskId: 'task', items: [request] }
      }
    }))
  ]
  const result = (done: boolean) =>
    projectProcessGroups({ runId: 'run', records, runFinished: done })
      .processGroups.flatMap((g) => g.items)
      .map((i) => [i.id, i.status, i.createdAt])
  expect(result(false)).toEqual([['call', 'running', 10]])
  expect(result(true)).toEqual([])
  records.push({
    seq: 4,
    createdAt: 18,
    entry: { kind: 'tool', toolName: 'cua_run_code', toolCallId: 'call', ok: true, content: 'ok' }
  })
  expect(result(false)).toEqual([['call', 'completed', 10]])
})
