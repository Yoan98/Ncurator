import { access, readdir, rm } from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  getWorkbenchLocator,
  insertWorkbenchReferenceToken,
  readOfficePlainText,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessageWithReferences,
  setupWorkbenchWithTempWorkspace,
  waitForApplyEntryByFileName,
  waitForWorkbenchApplyRecordStatus,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'
import { WPS_OFFICE_COVERAGE_TARGETS, waitForWpsDispatch } from '../../../../harness/e2e/wpsSync'

const CASE_ID = 'wps-sync-dispatch-on-write-and-revert'
const MARKER = 'wps-dispatch-e2e-914'
const UI_TIMEOUT_MS = 30_000
const CASE_TIMEOUT_MS = WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS * WPS_OFFICE_COVERAGE_TARGETS.length

describe('workbench result e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: ['WB-WPS-001-AC2', 'WB-WPS-001-AC3', 'WB-WPS-001-AC4'],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['apply'],
        description:
          '真实 AI 写回并回退 docx / xlsx / pptx 后，馆长回环 /status 对各路径记录 open dispatch。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        // 独占：回环固定优先端口 18723，并行包测会抢端口导致 /status 读到别的实例。
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          // Helpers without an explicit locator timeout must not wait for the whole release deadline.
          page.setDefaultTimeout(UI_TIMEOUT_MS)
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID,
            prepareWorkspace: async (rootPath) => {
              // Trim only this temporary copy before the real UI scan/index workflow.
              // Unrelated large documents must not dominate the WPS dispatch setup.
              const targetNames = new Set(WPS_OFFICE_COVERAGE_TARGETS.map((target) => target.fileName))
              for (const fileName of targetNames) await access(path.join(rootPath, fileName))
              for (const entry of await readdir(rootPath)) {
                if (!targetNames.has(entry)) {
                  await rm(path.join(rootPath, entry), { recursive: true, force: true })
                }
              }
            }
          })
          const files: Array<{
            kind: string
            fileName: string
            marker: string
            beforeText: string
            afterApplyText: string
            afterRevertText: string
            applyDispatchCount: number
            revertDispatchCount: number
          }> = []
          for (const target of WPS_OFFICE_COVERAGE_TARGETS) {
            const step = <T>(name: string, message: string, run: () => Promise<T>): Promise<T> => {
              const input = {
                name: `${target.kind}-${name}`,
                message,
                data: { fileName: target.fileName }
              }
              runtime.signal({ ...input, name: `${input.name}-started` })
              return runtime.step({ ...input, run })
            }
            const targetPath = path.join(setup.workspace.rootPath, target.fileName)
            const marker = `${MARKER}-${target.kind}`
            const beforeText = await readOfficePlainText(targetPath)
            await insertWorkbenchReferenceToken(page, target.fileName)
            const startedAtMs = Date.now()
            await sendWorkbenchMessageWithReferences(page, target.prompt(marker, target.fileName))
            const evidence = await waitForWorkbenchAiRunCompletion(
              runtime,
              startedAtMs,
              setup.env.modelName,
              WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
              { page, blockerPolicy: 'auto_approve' }
            )
            recordWorkbenchAiEvidence(runtime, evidence, 0.8)
            const afterApplyText = await step(
              'read-written-file',
              '读取 AI 写回后的真实文件。',
              () => readOfficePlainText(targetPath)
            )
            const applyDispatch = await step(
              'wait-write-dispatch',
              '核对写回后的 WPS dispatch。',
              () => waitForWpsDispatch({ filePath: targetPath, afterAt: startedAtMs })
            )
            await step('open-review', '打开本次修改入口和审核面板。', async () => {
              const applyEntry = await waitForApplyEntryByFileName(page, target.fileName)
              await applyEntry.click({ timeout: UI_TIMEOUT_MS })
              await getWorkbenchLocator(page, workbenchSelectors.applyPanel).waitFor({
                state: 'visible',
                timeout: UI_TIMEOUT_MS
              })
            })
            await step('open-revert-confirmation', '点击回退并等待确认弹窗。', async () => {
              await getWorkbenchLocator(page, workbenchSelectors.applyRevertButton).click({
                timeout: UI_TIMEOUT_MS
              })
              await page
                .getByText('回退这次修改？')
                .waitFor({ state: 'visible', timeout: UI_TIMEOUT_MS })
            })
            await step('confirm-revert', '确认回退并核对回退终态。', async () => {
              await getWorkbenchLocator(page, workbenchSelectors.applyRevertConfirmButton).click({
                timeout: UI_TIMEOUT_MS
              })
              await waitForWorkbenchApplyRecordStatus(page, 'reverted')
            })
            const afterRevertText = await step('read-reverted-file', '读取回退后的真实文件。', () =>
              readOfficePlainText(targetPath)
            )
            const revertDispatch = await step(
              'wait-revert-dispatch',
              '核对回退后的新增 WPS dispatch。',
              () =>
                waitForWpsDispatch({
                  filePath: targetPath,
                  afterAt: startedAtMs,
                  minCount: applyDispatch.count + 1
                })
            )
            files.push({
              kind: target.kind,
              fileName: target.fileName,
              marker,
              beforeText,
              afterApplyText,
              afterRevertText,
              applyDispatchCount: applyDispatch.count,
              revertDispatchCount: revertDispatch.count
            })
          }
          return { files }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.files.length === WPS_OFFICE_COVERAGE_TARGETS.length &&
              result.files.every(
                (file) =>
                  !file.beforeText.includes(file.marker) &&
                  file.afterApplyText.includes(file.marker) &&
                  file.afterRevertText === file.beforeText &&
                  file.applyDispatchCount >= 1 &&
                  file.revertDispatchCount > file.applyDispatchCount
              ),
            {
              name: 'workbench-wps-sync-dispatch-on-write-and-revert',
              message:
                'AI 写回真实 docx / xlsx / pptx 后馆长 /status 应记录各路径 dispatch，回退成功后再记一次，对齐 WB-WPS-001-AC2、WB-WPS-001-AC3。',
              data: result.files.map((file) => ({
                kind: file.kind,
                fileName: file.fileName,
                applyDispatchCount: file.applyDispatchCount,
                revertDispatchCount: file.revertDispatchCount,
                markerApplied: file.afterApplyText.includes(file.marker),
                reverted: file.afterRevertText === file.beforeText
              }))
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    CASE_TIMEOUT_MS
  )
})
