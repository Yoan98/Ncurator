import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  appendWorkbenchInputText,
  getWorkbenchLocator,
  insertWorkbenchReferenceToken,
  setupWorkbenchWithTempWorkspace,
  submitWorkbenchCurrentDraft,
  waitForApplyEntry,
  waitForWorkbenchAiEvent,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'cancelled-run-keeps-artifact'
const BEFORE_TEXT = 'cedar-markdown-preview-442'
const AFTER_TEXT = 'cedar-cancelled-artifact-731'

describe('workbench run e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        requirement: 'WB-COMPOSER-006',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['blocker'],
        description: '文件修改落地后取消运行，仍保留文件卡片和审核模式。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID
          })
          const targetPath = path.join(setup.workspace.rootPath, 'workbench-preview.md')

          await insertWorkbenchReferenceToken(page, 'workbench-preview.md')
          await appendWorkbenchInputText(
            page,
            `请用内置文本编辑工具修改这个文件，把唯一的 ${BEFORE_TEXT} 改成 ${AFTER_TEXT}，并保留可审核的修改记录。保存成功后，另开一条终端命令等待 60 秒。终端命令只用于等待，等待完成后再读取文件核对并回复。`
          )
          await submitWorkbenchCurrentDraft(page)

          const runStarted = await waitForWorkbenchAiEvent(runtime, {
            name: 'cancelled_artifact_run_started',
            matches: (event) => event.type === 'run_started'
          })
          await expect
            .poll(() => fs.readFile(targetPath, 'utf8'), {
              timeout: WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
              interval: 250
            })
            .toContain(AFTER_TEXT)

          const sendButton = getWorkbenchLocator(page, workbenchSelectors.sendButton)
          await page.waitForFunction(
            (testId) =>
              document
                .querySelector(`[data-testid="${testId}"]`)
                ?.getAttribute('aria-label')
                ?.includes('终止本次运行') ?? false,
            workbenchSelectors.sendButton
          )
          await sendButton.click()
          await waitForWorkbenchAiEvent(runtime, {
            name: 'run_cancelled_after_artifact',
            matches: (event) => event.type === 'run_cancelled' && event.runId === runStarted.runId
          })

          const applyEntry = await waitForApplyEntry(page)
          const applyEntryText = ((await applyEntry.textContent()) || '').trim()
          const assistantText = (
            (await page
              .locator('div[data-testid^="workbench-assistant-turn-"]')
              .last()
              .textContent()
              .catch(() => '')) || ''
          ).trim()
          const failureCardCount = await page
            .locator(`[data-testid^="${workbenchSelectors.assistantRunFailurePrefix}-"]`)
            .count()
          const waitingForUserCount = await page
            .getByTestId(workbenchSelectors.assistantApprovalWaiting)
            .count()
          const fileContent = await fs.readFile(targetPath, 'utf8')

          await applyEntry.click()
          await getWorkbenchLocator(page, workbenchSelectors.textDiffViewer).waitFor({
            state: 'visible',
            timeout: 30_000
          })

          return {
            assistantText,
            failureCardCount,
            waitingForUserCount,
            applyEntryText,
            fileContent,
            diffVisible: await getWorkbenchLocator(
              page,
              workbenchSelectors.textDiffViewer
            ).isVisible()
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            !result.assistantText.includes('已取消') &&
              !result.assistantText.includes('失败：') &&
              result.failureCardCount === 0 &&
              result.waitingForUserCount === 0 &&
              result.applyEntryText.includes('workbench-preview.md') &&
              result.fileContent.includes(AFTER_TEXT) &&
              !result.fileContent.includes(BEFORE_TEXT) &&
              result.diffVisible,
            {
              name: 'cancelled-run-keeps-applied-file-artifact',
              message:
                '文件修改成功后取消运行，不应保留取消/失败内容或等待状态，但修改文件入口和审核模式必须保留。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
