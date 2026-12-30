import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  getWorkbenchLocator,
  getWorkbenchPrefixLocator,
  insertWorkbenchReferenceToken,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessageWithReferences,
  setupWorkbenchWithTempWorkspace,
  waitForApplyEntryByFileName,
  waitForWorkbenchAiRunCompletion,
  waitForWorkbenchApplyRecordStatus,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'text-multi-round-review-live'
const FILE_NAME = 'round-note.txt'
const UNTOUCHED_FILE = 'keep-note.txt'
const ORIGINAL = '负责人：甲\n状态：草稿\n备注：保持不动\n'
const AFTER_FIRST = '负责人：乙\n状态：草稿\n备注：保持不动\n'
const AFTER_SECOND = '负责人：丙\n状态：草稿\n备注：保持不动\n'

describe('workbench result e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        // 真实模型连续两轮修改同一文件，核对历史审核对比版本和逐轮回退。
        // 精确匹配失败与逐批回退由固定回复场景 text-edit-batches 覆盖。
        requirement: 'WB-APPLY-006',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['apply'],
        description:
          '真实 AI 连续两轮修改同一文本文件，核对每轮审核的对比版本、未改动文件和逐轮回退到原始字节。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID,
            prepareWorkspace: async (rootPath) => {
              await fs.writeFile(path.join(rootPath, FILE_NAME), ORIGINAL, 'utf8')
              await fs.writeFile(path.join(rootPath, UNTOUCHED_FILE), '不要修改这份文件。\n', 'utf8')
            }
          })
          const targetPath = path.join(setup.workspace.rootPath, FILE_NAME)
          const untouchedPath = path.join(setup.workspace.rootPath, UNTOUCHED_FILE)
          const untouchedBefore = await fs.readFile(untouchedPath)
          const originalBytes = await fs.readFile(targetPath)

          const firstStartedAt = Date.now()
          await insertWorkbenchReferenceToken(page, FILE_NAME)
          await sendWorkbenchMessageWithReferences(
            page,
            '请用内置文本编辑工具修改刚选中的文件，并保留可审核的修改记录：只把“负责人：甲”这一行改成“负责人：乙”，其他文字、行序和换行保持不变。改完后告诉我已写回，不要修改其他文件。'
          )
          const firstEvidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            firstStartedAt,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, firstEvidence, 0.8)
          await waitForApplyEntryByFileName(page, FILE_NAME)
          const afterFirstText = await fs.readFile(targetPath, 'utf8')
          const afterFirstBytes = await fs.readFile(targetPath)

          const secondStartedAt = Date.now()
          await insertWorkbenchReferenceToken(page, FILE_NAME)
          await sendWorkbenchMessageWithReferences(
            page,
            '请再次用内置文本编辑工具修改刚选中的文件，同样保留可审核的修改记录：只把“负责人：乙”这一行改成“负责人：丙”，其他文字、行序和换行保持不变。改完后告诉我已写回，不要修改其他文件。'
          )
          const secondEvidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            secondStartedAt,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, secondEvidence, 0.8)
          await waitForApplyEntryByFileName(page, FILE_NAME)
          const afterSecondText = await fs.readFile(targetPath, 'utf8')

          const entries = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantTurnApplyPrefix
          ).filter({ hasText: FILE_NAME })
          const entryCount = await entries.count()
          const readDiff = async (
            index: number,
            expectedOriginal: string
          ): Promise<{ original: string; modified: string }> => {
            await entries.nth(index).click()
            const viewer = getWorkbenchLocator(page, workbenchSelectors.textDiffViewer)
            await viewer.waitFor({ state: 'visible', timeout: 30_000 })
            const readSide = async (side: 'original' | 'modified') =>
              (await viewer.locator(`.editor.${side} .view-line`).allTextContents()).join('')
            let original = ''
            let modified = ''
            for (let attempt = 0; attempt < 80; attempt += 1) {
              original = await readSide('original')
              modified = await readSide('modified')
              if (original.includes(expectedOriginal) && modified.includes('负责人：丙')) break
              await new Promise((resolve) => setTimeout(resolve, 250))
            }
            return { original, modified }
          }

          const firstRoundDiff = await readDiff(0, '负责人：甲')
          const secondRoundDiff = await readDiff(1, '负责人：乙')

          const revertRound = async (index: number): Promise<void> => {
            await entries.nth(index).click()
            await getWorkbenchLocator(page, workbenchSelectors.applyRevertButton).click({
              timeout: 10_000
            })
            await page.getByText('回退这次修改？').waitFor({ state: 'visible', timeout: 10_000 })
            await getWorkbenchLocator(page, workbenchSelectors.applyRevertConfirmButton).click({
              timeout: 10_000
            })
            await waitForWorkbenchApplyRecordStatus(page, 'reverted')
          }

          await revertRound(1)
          const afterSecondRevertBytes = await fs.readFile(targetPath)
          const afterSecondRevertStatus = (
            (await entries.nth(1).textContent()) || ''
          ).trim()
          await revertRound(0)
          const afterFirstRevertBytes = await fs.readFile(targetPath)
          const afterFirstRevertStatus = ((await entries.nth(0).textContent()) || '').trim()
          const untouchedAfter = await fs.readFile(untouchedPath)

          return {
            afterFirstText,
            afterSecondText,
            entryCount,
            firstRoundDiff,
            secondRoundDiff,
            afterSecondRevertBytes: afterSecondRevertBytes.equals(afterFirstBytes),
            afterFirstRevertBytes: afterFirstRevertBytes.equals(originalBytes),
            originalRestoredAsText: afterFirstRevertBytes.toString('utf8') === ORIGINAL,
            afterSecondRevertStatus,
            afterFirstRevertStatus,
            untouchedUnchanged: untouchedAfter.equals(untouchedBefore)
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.afterFirstText === AFTER_FIRST &&
              result.afterSecondText === AFTER_SECOND &&
              result.entryCount === 2 &&
              result.firstRoundDiff.original.includes('负责人：甲') &&
              result.firstRoundDiff.modified.includes('负责人：丙') &&
              result.secondRoundDiff.original.includes('负责人：乙') &&
              result.secondRoundDiff.modified.includes('负责人：丙') &&
              result.afterSecondRevertBytes &&
              result.afterFirstRevertBytes &&
              result.originalRestoredAsText &&
              result.afterSecondRevertStatus.includes('已回退') &&
              result.afterFirstRevertStatus.includes('已回退') &&
              result.untouchedUnchanged,
            {
              name: 'workbench-text-multi-round-review-real',
              message:
                '真实模型连续两轮修改同一文本后，历史审核左边分别是对应轮次修改前内容、右边是当前文件；逐轮回退先恢复上一轮保存结果，再恢复原始字节，其他文件不变。',
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS * 2
  )
})
