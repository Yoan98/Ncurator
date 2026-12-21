import path from 'node:path'
import fs from 'node:fs/promises'
import { describe, it } from 'vitest'
import type { AiLlmIoRecord } from '../../../../../src/shared/types'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import { runElectronEngineScenario } from '../../../../harness/backend/engineRuntimeRunner'

const CASE_ID = 'human-video-edit-live'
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
        description: '空 Skill 环境下按六轮用户意见剪辑、混音并交付横竖版。',
        fixtures: ['tests/fixtures/workspace/lunar-edit'],
        outputFiles: ['electron-host/evidence.zip', 'electron-host/result.json'],
        runMode: 'single',
        execute: async (runtime) => {
          const directory = path.join(runtime.workspaceRoot, 'electron-host')
          try {
            const result = await runElectronEngineScenario(
              CASE_ID,
              directory,
              runtime.runId,
              path.join(runtime.workspaceRoot, 'lunar-edit')
            )
            result.events.forEach((event) => runtime.eventCollector.add(event))
            return result
          } finally {
            const rounds = (await fs.readdir(directory))
              .filter((name) => /^round-\d+-io\.json$/.test(name))
              .sort()
            for (const round of rounds) {
              const calls: AiLlmIoRecord[] = JSON.parse(
                await fs.readFile(path.join(directory, round), 'utf8')
              )
              for (const call of calls) runtime.eventCollector.addLlmIo(call)
            }
          }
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
    60 * 60_000
  )
})
