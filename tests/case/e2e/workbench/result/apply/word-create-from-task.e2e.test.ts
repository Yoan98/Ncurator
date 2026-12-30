import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  getWorkbenchPrefixLocator,
  readDocxPlainText,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForApplyEntryByFileName,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'word-create-from-task'
const FILE_NAME = '项目周会纪要.docx'
const MARKER = 'cedar-word-create-419'

describe('workbench result e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        // 真实模型只按自然任务选择创建方式。保存时机与修改入口卡片由固定回复场景覆盖。
        requirement: 'WB-APPLY-002',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['apply'],
        description: '真实 AI 在工作区新建 Word 文档，从磁盘读回标题、正文和未改动的工作区文件。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, { caseId: CASE_ID })
          const rootPath = setup.workspace.rootPath
          const beforeEntries = (await readdir(rootPath)).sort()
          const startedAtMs = Date.now()
          await sendWorkbenchMessage(
            page,
            `请在工作区新建一份 Word 文档“${FILE_NAME}”。文档标题写“项目周会纪要”，正文先写一段本周进展，再写一段下一步计划，两段正文都要出现唯一标记“${MARKER}”。写好后告诉我已写回，不要改动工作区里的其他文件。`
          )
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            startedAtMs,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, evidence, 0.8)
          const targetPath = path.join(rootPath, FILE_NAME)
          const createdText = await readDocxPlainText(targetPath).catch(() => '')
          const afterEntries = (await readdir(rootPath)).sort()
          const applyEntry = await waitForApplyEntryByFileName(page, FILE_NAME)
          const applyEntryText = ((await applyEntry.textContent()) || '').trim()
          return {
            createdTitle: createdText.includes('项目周会纪要'),
            createdProgress: createdText.includes('本周进展'),
            createdNextStep: createdText.includes('下一步计划'),
            createdMarkerCount: createdText.split(MARKER).length - 1,
            addedEntries: afterEntries.filter((name) => !beforeEntries.includes(name)),
            removedEntries: beforeEntries.filter((name) => !afterEntries.includes(name)),
            applyEntryNamesFile: applyEntryText.includes(FILE_NAME),
            applyEntryCount: await getWorkbenchPrefixLocator(
              page,
              workbenchSelectors.assistantTurnApplyPrefix
            )
              .filter({ hasText: FILE_NAME })
              .count()
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.createdTitle &&
              result.createdProgress &&
              result.createdNextStep &&
              result.createdMarkerCount === 2 &&
              result.addedEntries.length === 1 &&
              result.addedEntries[0] === FILE_NAME &&
              result.removedEntries.length === 0 &&
              result.applyEntryNamesFile &&
              result.applyEntryCount === 1,
            {
              name: 'workbench-word-create-from-task-real',
              message:
                '真实模型新建的 Word 应可从磁盘读回标题和两段正文，工作区只新增该文件，且修改入口只列一次。',
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
