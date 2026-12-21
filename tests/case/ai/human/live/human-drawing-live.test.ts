import path from 'node:path'
import { describe, it } from 'vitest'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import { runElectronEngineScenario } from '../../../../harness/backend/engineRuntimeRunner'

const CASE_ID = 'human-drawing-live'
describe('AI media', () => {
  it(
    CASE_ID,
    async () => {
      await runBackendCase({
        caseId: CASE_ID,
        domain: 'ai',
        suite: 'human',
        groups: ['live'],
        harnessMode: 'live',
        knowledge: 'none',
        description: '无 Skill 制作像素画，局部改色并根据参考图创作头像。',
        fixtures: ['tests/fixtures/workspace/media'],
        outputFiles: ['electron-host/evidence.zip', 'electron-host/result.json'],
        runMode: 'single',
        execute: async (runtime) => {
          const result = await runElectronEngineScenario(
            CASE_ID,
            path.join(runtime.workspaceRoot, 'electron-host'),
            runtime.runId,
            path.join(runtime.workspaceRoot, 'media')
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
    1500000
  )
})
