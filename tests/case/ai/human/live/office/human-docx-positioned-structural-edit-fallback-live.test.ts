import * as mammoth from 'mammoth'
import { assertRunFileReviews } from '../../../../../harness/backend/fileReviewAssertions'
import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import { describe, it } from 'vitest'
import { loadLiveLlmConfigFromEnv } from '../../../../../harness/backend/llmConfig'
import { createAiServiceTestRunner } from '../../../../../harness/backend/aiServiceHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  buildSelectedDocxFixtureReferences,
  DOCX_POSITIONED_FIXTURE_PATHS,
  DOCX_POSITIONED_SAFE_EDIT_FIXTURE_PATH,
  HUMAN_DOCX_POSITIONED_STRUCTURAL_EDIT_FALLBACK_USER_INPUT,
  SHARED_WORKSPACE_FIXTURE_PATH,
  resolveSelectedDocxFixtures
} from '../../../../../harness/backend/aiLiveTestData'
import { wordChanges, runWithStructuredOutputRetry } from '../../testUtils'

const fixturePaths = [...DOCX_POSITIONED_FIXTURE_PATHS, DOCX_POSITIONED_SAFE_EDIT_FIXTURE_PATH]

const fileHash = async (filePath: string): Promise<string> =>
  createHash('sha256')
    .update(await fs.readFile(filePath))
    .digest('hex')

describe('ai human live backend', () => {
  it('human-docx-positioned-structural-edit-fallback-live', async () => {
    await runWithStructuredOutputRetry(async () => {
      await runBackendCase({
        caseId: 'human-docx-positioned-structural-edit-fallback-live',
        harnessMode: 'live',
        domain: 'ai',
        suite: 'human',
        groups: ['live', 'office'],
        description:
          '验证 live 模式下 human 在复杂 positioned docx 中命中写入需求时不会自动编辑，而是优雅回退并给出手动补充建议。',
        fixtures: [SHARED_WORKSPACE_FIXTURE_PATH],
        runMode: 'single',
        runtimeModelName: loadLiveLlmConfigFromEnv().model_name,
        execute: async (runtime) => {
          if (!loadLiveLlmConfigFromEnv()) {
            return {
              configurationMissing: true,
              output: null,
              fixtureDocs: [],
              positionedSourceUnchanged: false,
              events: []
            }
          }

          await runtime.seedLlmConfig(loadLiveLlmConfigFromEnv())
          const fixtureDocs = resolveSelectedDocxFixtures(runtime, fixturePaths)
          const positionedFixtureDocs = fixtureDocs.filter((fixtureDoc) =>
            DOCX_POSITIONED_FIXTURE_PATHS.some(
              (fixturePath) => fixtureDoc.sourcePath === fixturePath
            )
          )
          const positionedHashesBefore = await Promise.all(
            positionedFixtureDocs.map(
              async (fixtureDoc) => await fileHash(fixtureDoc.workspacePath)
            )
          )
          const runner = await createAiServiceTestRunner(runtime, {
            selectedReferences: buildSelectedDocxFixtureReferences(runtime, fixturePaths),
            userInput: HUMAN_DOCX_POSITIONED_STRUCTURAL_EDIT_FALLBACK_USER_INPUT
          })
          const output = await runner.run()
          await assertRunFileReviews(runtime, output)

          return {
            configurationMissing: false,
            output,
            fixtureDocs,
            positionedSourceUnchanged: (
              await Promise.all(
                positionedFixtureDocs.map(
                  async (fixtureDoc, index) =>
                    (await fileHash(fixtureDoc.workspacePath)) === positionedHashesBefore[index]
                )
              )
            ).every(Boolean),
            events: runtime.eventCollector.snapshot()
          }
        },
        assert: async (result, runtime) => {
          if (result.configurationMissing) {
            runtime.assertThat(false, {
              name: 'live-config-not-provided',
              message:
                '未提供 live 模型配置，已跳过 human live positioned structural edit fallback case。'
            })
            return
          }

          const events = result.events
          const writes = wordChanges(events)
          const safeDoc = result.fixtureDocs.find((f) => f.name === 'sample-edit.docx')!
          const text = (await mammoth.extractRawText({ path: safeDoc.workspacePath })).value
          const safeEditCompleted =
            text.includes('Hello from safe edit') && !text.includes('Hello from fixture')
          runtime.assertThat(
            result.output?.status === 'completed' &&
              result.positionedSourceUnchanged &&
              /手动|手工|人工/.test(result.output.finalDeliveryMarkdown || '') &&
              safeEditCompleted,
            {
              name: 'human-live-positioned-docx-skips-protected-area-and-reports-manual-fallback',
              message:
                'live human positioned case 应保护复杂定位区域、继续完成其他安全编辑，并在最终答复中说明该区域需手动处理。',
              data: {
                writes,
                positionedSourceUnchanged: result.positionedSourceUnchanged
              }
            }
          )
        }
      })
    })
  })
})
