import { it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { openEditorScenario } from '../../../../../harness/e2e/computerUse'
import { WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS } from '../../../../../harness/e2e/workbench'

const CASE_ID = 'computer-use-always-allow'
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
      description: '应用许可跨任务、伙伴和CubeBun重启复用。',
      fixtures: [],
      execute: async (runtime) => {
        const editor = await openEditorScenario(runtime, CASE_ID)
        const task = await editor.start('第一次')
        await task.choose('application', 'always')
        await task.complete('第一次')
        await (await editor.start('新任务')).complete('新任务')
        await editor.newPartner()
        await (await editor.start('新伙伴')).complete('新伙伴')
        await editor.restart()
        await (await editor.start('重启后')).complete('重启后')
        return editor.results
      },
      assert: async (results, runtime) => {
        await runtime.assertThat(results.length === 4 && new Set(results).size === results.length, {
          name: CASE_ID,
          message: '核对已完成交互的独立任务数量及每轮编辑结果',
          data: { runs: results }
        })
      }
    })
  },
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
)
