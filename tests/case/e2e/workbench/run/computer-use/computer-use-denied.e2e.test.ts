import { it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { openEditorScenario } from '../../../../../harness/e2e/computerUse'
import { WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS } from '../../../../../harness/e2e/workbench'

const CASE_ID = 'computer-use-denied'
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
      description: '完全访问下的应用授权拒绝。',
      fixtures: [],
      execute: async (runtime) => {
        const editor = await openEditorScenario(runtime, CASE_ID)
        await editor.fullAccess()
        const task = await editor.start('不应写入')
        await task.choose('application', 'reject')
        await task.complete(editor.initial)
        return editor.results
      },
      assert: async (results, runtime) => {
        await runtime.assertThat(results.length === 1 && new Set(results).size === results.length, {
          name: CASE_ID,
          message: '核对已完成交互的独立任务数量及每轮编辑结果',
          data: { runs: results }
        })
      }
    })
  },
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
)
