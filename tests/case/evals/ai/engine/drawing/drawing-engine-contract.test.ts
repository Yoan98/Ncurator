import { describe, it } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { runElectronEngineScenario } from '../../../../../harness/backend/engineRuntimeRunner'

const CASE_ID = 'drawing-engine-contract'
describe('AI media', () => {
  it(
    CASE_ID,
    async () => {
      await runBackendCase({
        caseId: CASE_ID,
        evaluation: 'EV-AI-ENGINE-005',
        domain: 'ai',
        suite: 'engine',
        groups: ['drawing'],
        harnessMode: 'engine-real',
        knowledge: 'none',
        description: '普通终端运行随包绘画命令，检查真实编码、文件交付及停止清理。',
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
