import { it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { openEditorScenario } from '../../../../harness/e2e/computerUse'
import { WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS } from '../../../../harness/e2e/workbench'

const CASE_ID = 'computer-use-approval'
it(
  CASE_ID,
  async () => {
    await runE2ECase({
      acceptance: ['WB-BLOCKER-004-AC2', 'WB-COMPOSER-009-AC5', 'WB-COMPOSER-009-AC9'],
      caseId: CASE_ID,
      domain: 'workbench',
      suite: 'run',
      groups: ['computer-use'],
      execution: 'exclusive',
      serviceMode: 'real',
      windowMode: 'visible',
      knowledge: 'none',
      runMode: 'single',
      description: '仅本次允许后继续原任务，新任务重新请求。',
      fixtures: [],
      execute: async (runtime) => {
        const editor = await openEditorScenario(runtime, CASE_ID)
        const first = await editor.start('已允许')
        await first.choose('application', 'once')
        await first.complete('已允许')
        const next = await editor.start('不应写入')
        await next.choose('application', 'reject')
        await next.complete('已允许')
        return editor.results
      },
      assert: async (results, runtime) => {
        await runtime.assertThat(results.length === 2 && new Set(results).size === results.length, {
          name: CASE_ID,
          message: '核对已完成交互的独立任务数量及每轮编辑结果',
          data: { runs: results }
        })
      }
    })
  },
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
)
