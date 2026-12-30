import { describe, it } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { runElectronEngineScenario } from '../../../../../harness/backend/engineRuntimeRunner'

const CASE_ID = 'video-editing-contract'
describe('AI media', () => {
  it(
    CASE_ID,
    async () => {
      await runBackendCase({
        caseId: CASE_ID,
        evaluation: 'EV-AI-ENGINE-005',
        domain: 'ai',
        suite: 'engine',
        groups: ['video-editing'],
        harnessMode: 'engine-real',
        knowledge: 'none',
        description: '内置终端、剪辑 CLI、多轨音画编码与区间预览来源，不启用绘图宿主。',
        fixtures: ['tests/fixtures/workspace/media'],
        runMode: 'single',
        execute: async (runtime) => {
          const result = await runElectronEngineScenario(CASE_ID, runtime)
          result.events.forEach((event) => runtime.eventCollector.add(event))
          return result
        },
        assert: async (result, runtime) => {
          for (const [name, passed] of Object.entries(result.checks))
            runtime.assertThat(passed, {
              name,
              message: name,
              data: { outputs: result.outputs, diagnostics: result.diagnostics }
            })
        }
      })
    },
    360000
  )
})
