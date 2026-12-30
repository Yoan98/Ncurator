import { describe, it } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { runElectronEngineScenario } from '../../../../../harness/backend/engineRuntimeRunner'

const CASE_ID = 'document-engine-contract'
describe('AI document engines', () => {
  it(
    CASE_ID,
    async () => {
      await runBackendCase({
        caseId: CASE_ID,
        evaluation: 'EV-AI-ENGINE-007',
        domain: 'ai',
        suite: 'engine',
        groups: ['runtime'],
        harnessMode: 'engine-real',
        knowledge: 'none',
        description: '从真实终端运行文档脚本，核对引擎发现、跨格式计算、保存、审核和回退。',
        fixtures: [
          'tests/fixtures/workspace/演示文稿/Q2经营复盘.pptx',
          'tests/fixtures/workspace/财务/云枢智服-9月费用预算.xlsx',
          'tests/fixtures/workspace/合同/星河项目服务合同.pdf'
        ],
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
