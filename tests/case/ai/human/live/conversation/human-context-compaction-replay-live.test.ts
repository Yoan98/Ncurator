import { expect, it } from 'vitest'
import type { ChatMessageLogEntry } from '../../../../../../src/shared/types'
import { projectMessageLogRecords } from '../../../../../../src/main/services/ai/human/memory/transcript'
import { createAiServiceTestRunner } from '../../../../../harness/backend/aiServiceHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  collectContinuationPrefixCacheReuse,
  continuationPrefixCacheAssertionData
} from '../../../../../harness/core/continuation-prefix-cache'

const caseId = 'human-context-compaction-replay-live'
const user = (
  messageId: string,
  content: string
): Extract<ChatMessageLogEntry, { kind: 'user' }> => ({
  kind: 'user',
  messageId,
  input: content,
  content,
  context: { attachments: [], selectedReferences: [] }
})

function inspection(region: string, owner: string, batch: string): ChatMessageLogEntry[] {
  const rows = Array.from({ length: 530 }, (_, i) =>
    [region, '扫码器-' + (i + 1), '复测', 20 + (i % 43) + 'ms', '通过'].join('\t')
  )
  const content = [region + '现场签收人：' + owner, ...rows, '封存批次：' + batch].join('\n')
  return [
    {
      kind: 'assistant',
      content: '',
      toolCalls: [{ id: batch, name: 'terminal_run', args: { command: 'cat ' + region + '.tsv' } }]
    },
    { kind: 'tool', toolName: 'terminal_run', toolCallId: batch, content, ok: true }
  ]
}

it(caseId, async () => {
  await runBackendCase({
    caseId,
    harnessMode: 'live',
    domain: 'ai',
    suite: 'human',
    groups: ['live', 'conversation'],
    description: '使用两批验收记录触发连续压缩，核对用户修订、后台交付、工具组和续接前缀。',
    fixtures: [],
    knowledge: 'none',
    runMode: 'single',
    messageLogAnnotationPartnerIds: () => [caseId],
    execute: async (runtime) => {
      const { chatMessageLog: log, subagent } = runtime.storageService
      const partnerId = caseId
      const runRound = async (round: number, userInput: string) => {
        const runId = runtime.runId + '-' + round
        const runner = await createAiServiceTestRunner(runtime, {
          userInput,
          partnerId,
          runId,
          humanRuntimeOverrides: { modelContextWindowTokens: 10_000 }
        })
        const output = await runner.run()
        const records = await log.listForModel(partnerId)
        return {
          runId,
          answer: output.finalDeliveryMarkdown ?? '',
          io: runner.io,
          projection: projectMessageLogRecords(records),
          cuts: runner.events.filter((event) => event.type === 'context_compaction_completed')
        }
      }
      runtime.createAiRunContext({ partnerId, runId: 'east' })
      const [agent] = subagent.enqueue(partnerId, [
        { name: '回单复核', instruction: '核对西区签收人变更单' }
      ])
      const initial =
        '核对东西两区的扫码器验收台账。每次答复都带归档号 KX-084，已封存的明细不再打开。'
      const receipt = '子 agent「现场复核」已完成，东区放行码为 QV-39。'
      await log.appendBatch({
        partnerId,
        runId: 'east',
        entries: [
          user('start', initial),
          ...inspection('东区', '夏青', 'EX-702'),
          {
            kind: 'assistant',
            content: '',
            toolCalls: [
              { id: 'lookup', name: 'load_toolset', args: { toolsetNames: ['chat-history'] } }
            ]
          },
          {
            kind: 'tool',
            toolName: 'load_toolset',
            toolCallId: 'lookup',
            content: '已加载 chat-history。',
            ok: true,
            displayInput: { loadingSuccessfulNames: ['chat-history'] }
          },
          {
            kind: 'annotation',
            eventType: 'toolset_state_updated',
            payload: { loadedToolsetIds: ['skill-management', 'subagent', 'chat-history'] }
          },
          {
            kind: 'task_receipt',
            messageId: 'receipt',
            input: receipt,
            content: receipt,
            context: {
              source: 'subagent',
              sourceTaskId: 'onsite',
              attachments: [],
              selectedReferences: []
            }
          }
        ]
      })
      const first = await runRound(1, '西区变更稍后再说，先告诉我东区签收人、封存批次和放行码。')
      const correction = '西区的签收人最终改成阮宁，以这次变更为准。'
      subagent.publish(log, partnerId, first.runId, {
        ...agent,
        childRunId: 'west',
        toolCallId: 'review',
        status: 'completed'
      })
      await log.appendBatch({
        partnerId,
        runId: 'west',
        entries: [
          {
            ...user('change', correction),
            context: {
              source: 'question_reply',
              sourceTaskId: 'change',
              attachments: [],
              selectedReferences: []
            }
          },
          ...inspection('西区', '陈舟', 'WX-580')
        ]
      })
      const second = await runRound(2, '合并两区最终签收人与封存批次，保留东区放行码。')
      const third = await runRound(3, '再给我一行可直接粘贴的最终清单，字段齐全，不用过程说明。')
      return { first, second, third, initial, correction, receipt }
    },
    assert: async ({ first, second, third, initial, correction, receipt }, runtime) => {
      const cache = collectContinuationPrefixCacheReuse({
        previousRunId: second.runId,
        nextRunId: third.runId,
        previousLlmIo: second.io,
        nextLlmIo: third.io
      })
      runtime.assertThat(cache.prefixPreserved, {
        name: 'continuation-prefix',
        message: '同一检查点的下一轮沿用完整请求前缀和工具定义',
        data: continuationPrefixCacheAssertionData(cache)
      })
      expect(first.cuts).toHaveLength(1)
      expect(first.cuts[0].pendingInputCount).toBe(2)
      expect(first.projection.loadedToolsetIds).toEqual(['subagent', 'chat-history'])
      expect(
        first.projection.compactionCheckpoint?.retainedUserMessages.map((x) => x.content)
      ).toEqual([initial])
      expect(first.io.find((x) => x.caller === 'human.context_compaction')?.user).not.toContain(
        receipt
      )
      expect(first.io.find((x) => x.caller === 'human.brain')?.user).toContain(receipt)
      expect(second.cuts).toHaveLength(1)
      expect(second.projection.loadedToolsetIds).toEqual([])
      const snapshots = second.projection.compactionCheckpoint!.retainedUserMessages.map(
        (x) => x.content
      )
      expect(snapshots).toContain(initial)
      expect(snapshots).toContain(correction)
      expect(snapshots).not.toContain(receipt)
      const summaries = second.io.filter((x) => x.caller === 'human.context_compaction')
      expect(summaries).toHaveLength(1)
      expect(summaries[0].user.split(first.cuts[0].summaryPreview)).toHaveLength(2)
      expect(summaries[0].user).not.toContain('东区\t扫码器-')
      expect(third.cuts).toHaveLength(0)
      for (const round of [first, second, third]) {
        for (const fact of ['KX-084', '夏青', 'EX-702', 'QV-39'])
          expect(round.answer).toContain(fact)
        if (round !== first) {
          expect(round.answer).toContain('阮宁')
          expect(round.answer).toContain('WX-580')
        }
      }
      expect(third.answer).not.toContain('陈舟')
    }
  })
})
