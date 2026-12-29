import { it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { openEditorScenario } from '../../../../../harness/e2e/computerUse'
import { WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS } from '../../../../../harness/e2e/workbench'

const CASE_ID = 'computer-use-system-input'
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
      description: '直接键鼠申请与应用授权独立，拒绝及允许仅在当前任务有效。',
      fixtures: [],
      execute: async (runtime) => {
        const editor = await openEditorScenario(runtime, CASE_ID)
        const denied = await editor.start('XX', 'keyboard')
        await denied.choose('application', 'always')
        await denied.choose('systemInput', 'reject')
        await denied.complete(editor.initial)
        const allowed = await editor.start('AB', 'keyboard')
        await allowed.choose('systemInput', 'once')
        await allowed.complete('AB')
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
