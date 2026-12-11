import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { createHumanTestRunner } from '../../../../harness/backend/humanHarness'
import type { BackendTestRuntime } from '../../../../harness/backend/test-types'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import { buildCompleteTaskDecision, filterAiRunEventsByType } from '../testUtils'

const questionArgs = {
  questions: [
    {
      id: 'accent',
      question: '封面强调哪种主色？',
      options: [{ id: 'blue', label: '蓝色', recommended: true }],
      multiSelect: false
    }
  ]
}

const multiQuestionArgs = {
  questions: [
    {
      id: 'accent',
      question: '封面强调哪种主色？',
      options: [
        { id: 'blue', label: '蓝色', recommended: true },
        { id: 'green', label: '绿色' }
      ]
    },
    {
      id: 'scope',
      question: '内容覆盖哪些来源？',
      options: [
        { id: 'local', label: '本地资料' },
        { id: 'web', label: '网页资料' }
      ],
      multiSelect: true
    },
    {
      id: 'format',
      question: '请说明最终交付形式'
    }
  ]
}

const followUpQuestionArgs = {
  questions: [
    {
      id: 'density',
      question: '内容密度如何安排？',
      options: [
        { id: 'compact', label: '精简' },
        { id: 'detailed', label: '详细' }
      ]
    }
  ]
}

describe('ai human question backend', () => {
  it('human-ask-user-question', () =>
    runBackendCase({
      ...questionCase({ questions: [multiQuestionArgs] }),
      caseId: 'human-ask-user-question'
    }))
  it('human-ask-user-question-runs-mixed-tools-in-order', () =>
    runBackendCase({
      ...questionCase({ questions: [questionArgs], write: true }),
      caseId: 'human-ask-user-question-runs-mixed-tools-in-order'
    }))
  it('human-ask-user-question-runs-multiple-calls-sequentially', () =>
    runBackendCase({
      ...questionCase({ questions: [questionArgs, followUpQuestionArgs] }),
      caseId: 'human-ask-user-question-runs-multiple-calls-sequentially'
    }))
  it('human-ask-user-question-does-not-auto-answer', () =>
    runBackendCase({
      ...questionCase({ questions: [questionArgs], autoApprove: true }),
      caseId: 'human-ask-user-question-does-not-auto-answer'
    }))
})

const questionCase = (scenario: {
  questions: Array<typeof questionArgs | typeof multiQuestionArgs | typeof followUpQuestionArgs>
  write?: boolean
  autoApprove?: boolean
}) => {
  const execute = async (runtime: BackendTestRuntime) => {
    const filePath = path.join(runtime.workspaceRoot, 'brief.md')
    await fs.writeFile(filePath, '主色：待定', 'utf8')
    const toolCalls: Array<{ name: string; args: Record<string, object | string> }> =
      scenario.questions.map((args) => ({ name: 'ask_user_question', args }))
    if (scenario.write)
      toolCalls.push({
        name: 'file_edit',
        args: {
          sourcePath: filePath,
          action: 'edit',
          edits: [{ oldText: '主色：待定', newText: '主色：蓝色' }]
        }
      })
    const runner = createHumanTestRunner(runtime, {
      approvalPolicy: scenario.autoApprove ? 'auto-approve' : undefined,
      structuredOutputScript: {
        'human.brain': [
          { output: { thought: { next: '确认剩余要求，继续已明确的工作' }, toolCalls } },
          ({ user }) => {
            if (!user.includes('提问已发送给用户，用户稍后会回复你，你可以先继续其他事项')) throw new Error('模型未读到提问回执')
            return buildCompleteTaskDecision({ summary: '可执行的工作已处理。' })
          }
        ]
      }
    })
    const output = await runner.run({ taskId: runtime.taskId, userInput: '完成封面明确的工作。' })
    return {
      status: output.status,
      events: runtime.eventCollector.snapshot(),
      transcript: await runner.ctx.loadMessageLog(),
      content: await fs.readFile(filePath, 'utf8')
    }
  }
  return {
    domain: 'ai' as const,
    suite: 'human',
    groups: ['mock-llm'],
    harnessMode: 'mock-llm' as const,
    description: '提问立即写入回执，并继续执行已有条件的工作。',
    fixtures: [],
    runMode: 'single' as const,
    execute,
    assert: (result: Awaited<ReturnType<typeof execute>>, runtime: BackendTestRuntime) => {
      const questions = filterAiRunEventsByType(result.events, 'human_interaction_required')
      const replies = filterAiRunEventsByType(result.events, 'human_interaction_resolved')
      const receipts = result.transcript.flatMap(({ entry }) =>
        entry.kind === 'tool' && entry.toolName === 'ask_user_question' ? [entry] : []
      )
      runtime.assertThat(
        result.status === 'completed' &&
          questions.length === scenario.questions.length &&
          replies.length === 0 &&
          new Set(questions.map((event) => event.interactionId)).size === questions.length &&
          receipts.length === questions.length &&
          receipts.every((entry, index) =>
            entry.ok &&
            entry.content === '提问已发送给用户，用户稍后会回复你，你可以先继续其他事项' &&
            entry.toolCallId === questions[index].interaction.toolCallId
          ) &&
          (!scenario.write || result.content === '主色：蓝色'),
        {
          name: 'question-receipts-continue-production-graph',
          message: '每个提问都有独立回执，图可继续而且不会隐式回答。',
          data: { questions, receipts, content: result.content }
        }
      )
    }
  }
}
