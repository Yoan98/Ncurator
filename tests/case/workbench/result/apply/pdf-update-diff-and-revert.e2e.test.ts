import fs from 'node:fs/promises'
import path from 'node:path'
import { it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  getWorkbenchLocator,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForApplyEntry,
  waitForWorkbenchAiRunCompletion,
  waitForWorkbenchApplyRecordStatus,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'pdf-update-diff-and-revert'
const name = '星河项目服务合同.pdf'
it(
  CASE_ID,
  async () => {
    await runE2ECase({
      acceptance: ['WB-PDF-001-AC1', 'WB-PDF-001-AC2', 'WB-PDF-001-AC3', 'WB-PDF-001-AC4'],
      caseId: CASE_ID,
      domain: 'workbench',
      suite: 'result',
      groups: ['apply'],
      description: '审核真实合同修改，定位到正式 PDF 并回退至原始版本。',
      fixtures: ['tests/fixtures/workspace/合同/星河项目服务合同.pdf'],
      serviceMode: 'real',
      execution: 'live',
      windowMode: 'visible',
      runMode: 'single',
      execute: async (runtime) => {
        const { page } = runtime
        const setup = await setupWorkbenchWithTempWorkspace(page, { caseId: CASE_ID })
        const target = path.join(setup.workspace.rootPath, '合同', name)
        const original = await fs.readFile(target)
        const start = Date.now()
        await sendWorkbenchMessage(
          page,
          '直接修改星河项目服务合同.pdf 原文件，把签订地改成杭州，公司名和地址里的武汉保留，文字仍要能复制。'
        )
        const evidence = await waitForWorkbenchAiRunCompletion(
          runtime,
          start,
          setup.env.modelName,
          WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
          { page, blockerPolicy: 'auto_approve' }
        )
        recordWorkbenchAiEvidence(runtime, evidence, 0.8)
        await (await waitForApplyEntry(page)).click()
        const viewer = getWorkbenchLocator(page, workbenchSelectors.pdfDiffViewer)
        const thumbnails = getWorkbenchLocator(page, workbenchSelectors.pdfDiffThumbnails).locator(
          'button'
        )
        const after = viewer.locator('[data-pdf-side="after"] [data-pdf-region]').first()
        await after.waitFor({ state: 'visible', timeout: 30000 })
        await viewer.locator('[data-pdf-side] img').nth(1).waitFor({ state: 'visible' })
        await viewer
          .locator('[data-pdf-side] img')
          .evaluateAll((images) =>
            Promise.all(images.map((img) => (img as HTMLImageElement).decode()))
          )
        const loaded = await viewer
          .locator('[data-pdf-side] img')
          .evaluateAll(
            (images) =>
              images.length === 2 &&
              images.every((img) => img instanceof HTMLImageElement && img.naturalWidth > 0)
          )
        const before = await viewer
          .locator('[data-pdf-side="before"] [data-pdf-region]')
          .first()
          .isVisible()
        const toolbar = page
          .locator('.nc-review-toolbar')
          .filter({ has: getWorkbenchLocator(page, workbenchSelectors.applyRevertButton) })
        const sharedToolbar = await toolbar.locator('.nc-document-counts').isVisible()
        await viewer.locator('button[aria-current="page"] img').waitFor({ state: 'visible' })
        await runtime.captureScreenshot({
          name: 'pdf-review',
          message: '核对工作台共用审核栏、双栏画面和缩略图。'
        })
        await viewer.getByRole('button', { name: '放大', exact: true }).click()
        const transforms = await viewer
          .locator('[data-pdf-side]')
          .evaluateAll((panes) =>
            panes.map((p) => new DOMMatrix(getComputedStyle(p.parentElement!).transform).a)
          )
        const synced =
          transforms.length === 2 && transforms[0] > 1 && transforms[0] === transforms[1]
        await viewer.getByRole('button', { name: '适应窗口' }).click()
        const changed = await thumbnails.count()
        await viewer.getByRole('button', { name: /全部/ }).click()
        const all = await thumbnails.count()
        await after.click()
        await page.locator('[data-pdf-page="1"] [data-pdf-location]').waitFor({ state: 'visible' })
        await page.locator('[data-pdf-page="1"] canvas').first().waitFor({ state: 'visible' })
        const located = await viewer.isHidden()
        await runtime.captureScreenshot({ name: 'pdf-locate', message: '正式文件定位到目标区域。' })
        await getWorkbenchLocator(page, workbenchSelectors.documentModeToggle).click()
        await after.waitFor({ state: 'visible' })
        await getWorkbenchLocator(page, workbenchSelectors.applyRevertButton).click()
        await getWorkbenchLocator(page, workbenchSelectors.applyRevertConfirmButton).click()
        await waitForWorkbenchApplyRecordStatus(page, 'reverted')
        return {
          loaded,
          sharedToolbar,
          synced,
          before,
          changed,
          all,
          located,
          restored: original.equals(await fs.readFile(target))
        }
      },
      assert: async (result, runtime) => {
        await runtime.assertThat(
          result.loaded &&
            result.sharedToolbar &&
            result.synced &&
            result.before &&
            result.changed === 1 &&
            result.all === 2 &&
            result.located &&
            result.restored,
          {
            name: 'pdf-review-navigation-revert',
            message: '仅标出合同变化页，点击高亮后定位到正式文件，回退恢复原始字节。',
            data: result
          }
        )
        await assertNoWorkbenchFakeSignals(runtime)
      }
    })
  },
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
)
