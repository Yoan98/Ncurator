import { describe, it } from 'vitest'
import { createHumanTestRunner } from '../../../../../harness/backend/humanHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  buildCompleteTaskDecision,
  buildLoadToolsetsDecision,
  filterAiRunEventsByType
} from '../testUtils'
import type { ChatMessageLogRecord } from '../../../../../../src/shared/types'
import { HUMAN_MAX_ACTIVE_TOOLS } from '../../../../../../src/main/services/ai/human/constants'

const PARTNER_ID = 'partner-toolset-memory-multi-run'

const readLatestLoadedToolsetIds = (records: ChatMessageLogRecord[]): string[] => {
  let loadedToolsetIds: string[] = []
  for (const record of records) {
    const entry = record.entry
    if (entry.kind === 'annotation' && entry.eventType === 'toolset_state_updated') {
      loadedToolsetIds = [...entry.payload.loadedToolsetIds]
    }
  }
  return loadedToolsetIds
}

describe('ai human mock-llm backend', () => {
  it('partner-skill-memory-multi-run', async () => {
    await runBackendCase({
      caseId: 'partner-skill-memory-multi-run',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description: '验证同一伙伴跨 run 仅恢复当前有效的外部工具组，重复加载不重复计数。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const states: string[][] = []
        const counts: number[] = []
        for (const name of ['scheduled-tasks', 'skill-management', 'scheduled-tasks'] as const) {
          const runner = createHumanTestRunner(runtime, {
            partnerId: PARTNER_ID,
            structuredOutputScript: {
              'human.brain': [
                {
                  output: buildLoadToolsetsDecision({
                    toolsetNames: [name],
                    summary: '加载 ' + name
                  })
                },
                { output: buildCompleteTaskDecision({ summary: '已处理工具组' }) }
              ]
            }
          })
          const result = await runner.run({ taskId: runtime.taskId, userInput: '加载 ' + name })
          if (result.status !== 'completed') throw Error('toolset load failed')
          const records = await runtime.storageService.chatMessageLog.list(PARTNER_ID)
          states.push(readLatestLoadedToolsetIds(records))
          const steps = filterAiRunEventsByType(runtime.eventCollector.snapshot(), 'human_step')
          counts.push(steps.at(-1)?.availableToolNames.length ?? 0)
        }
        return { states, counts }
      },
      assert: async (result, runtime) => {
        const { states, counts } = result
        runtime.assertThat(
          states[0].join(',') === 'scheduled-tasks' &&
            states[1].join(',') === 'scheduled-tasks,skill-management' &&
            states[2].join(',') === states[1].join(',') &&
            counts[1] === counts[2] &&
            counts[1] > counts[0] &&
            counts[1] <= HUMAN_MAX_ACTIVE_TOOLS,
          {
            name: 'partner-toolsets-persist',
            message: '同一伙伴跨任务保留已加载工具组并去重。',
            data: result
          }
        )
      }
    })
  })
})
