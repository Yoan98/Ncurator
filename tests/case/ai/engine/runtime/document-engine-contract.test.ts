import path from 'node:path'
import { describe, it } from 'vitest'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import { runElectronEngineScenario } from '../../../../harness/backend/engineRuntimeRunner'

const CASE_ID = 'document-engine-contract'
describe('AI document engines', () => {
  it(
    CASE_ID,
    async () => {
      await runBackendCase({
        caseId: CASE_ID,
        domain: 'ai',
        suite: 'engine',
        groups: ['runtime'],
        harnessMode: 'engine-real',
        knowledge: 'none',
        description: '从真实终端运行文档脚本，核对引擎发现、跨格式计算、保存、审核和回退。',
        fixtures: ['tests/fixtures/showcase'],
        outputFiles: ['electron-host/evidence.zip', 'electron-host/result.json'],
        runMode: 'single',
        execute: async (runtime) => {
          const result = await runElectronEngineScenario(
            CASE_ID,
            path.join(runtime.workspaceRoot, 'electron-host'),
            runtime.runId,
            path.join(runtime.workspaceRoot, 'showcase')
          )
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
