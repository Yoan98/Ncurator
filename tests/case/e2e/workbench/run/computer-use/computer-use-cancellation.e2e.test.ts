import { it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { openEditorScenario } from '../../../../../harness/e2e/computerUse'
import { WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS } from '../../../../../harness/e2e/workbench'

const CASE_ID = 'computer-use-cancellation'
it(
  CASE_ID,
  async () => {
    await runE2ECase({
      requirement: 'WB-BLOCKER-004',
      caseId: CASE_ID,
      domain: 'workbench',
      suite: 'run',
      groups: ['computer-use'],
      execution: 'exclusive',
      serviceMode: 'real',
      windowMode: 'visible',
      knowledge: 'none',
      runMode: 'single',
      description: '等待授权中停止，执行时关闭开关，重开后不重放。',
      fixtures: [],
      execute: async (runtime) => {
        const editor = await openEditorScenario(runtime, CASE_ID)
        const waiting = await editor.start('不应写入')
        await waiting.stop()
        await editor.newPartner()
        const running = await editor.start('第一步', 'two-saves')
        await running.choose('application', 'once')
        await running.disableAfterSave('第一步')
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
