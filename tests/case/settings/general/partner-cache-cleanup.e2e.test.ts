import fs from 'node:fs/promises'
import path from 'node:path'
import dayjs from 'dayjs'
import { describe, expect, it } from 'vitest'
import { settingsSelectors } from '../../../../src/renderer/src/testing/selectors'
import { runE2ECase, type E2ETestRuntime } from '../../../harness/e2e/run-e2e-case'
import {
  openNativeConfirmation,
  dismissNativeConfirmation
} from '../../../harness/e2e/nativeConfirm'
import { navigateToSettingsSection } from '../../../harness/e2e/settings'
import {
  createPartnerThroughWorkbenchUi,
  selectWorkbenchModel,
  selectWorkbenchExecutionPermission,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForWorkbenchAiRunCompletion,
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
} from '../../../harness/e2e/workbench'

const exists = async (file: string): Promise<boolean> =>
  fs
    .access(file)
    .then(() => true)
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    })
const generateCache = async (
  runtime: E2ETestRuntime,
  name: string,
  model: string,
  source?: string
): Promise<{ partnerId: string; file: string; completed: boolean }> => {
  await createPartnerThroughWorkbenchUi(runtime.page, name)
  await selectWorkbenchModel(runtime.page, model)
  await selectWorkbenchExecutionPermission(runtime.page, '完全访问')
  const partnerId = await runtime.page.evaluate(
    async (name) => (await window.api.partnerList()).find((item) => item.name === name)!.id,
    name
  )
  const file = path.join(
    runtime.userDataDir,
    'partners',
    partnerId,
    'runtime',
    'assets',
    'cleanup-case',
    'cache.txt'
  )
  const started = Date.now()
  await sendWorkbenchMessage(
    runtime.page,
    `请使用 file_write 工具创建 ${file}，内容为 cache-data。` +
      (source ? `再使用 file_write 工具将 ${source} 的全文替换为 updated formal file。` : '') +
      '请实际完成文件写入，最后只回复完成。'
  )
  const evidence = await waitForWorkbenchAiRunCompletion(runtime, started, model)
  if (!(await exists(file))) throw new Error('真实工具没有生成目标运行资源')
  return {
    partnerId,
    file,
    completed: evidence.events.some((event) => event.type === 'run_completed')
  }
}

describe('settings partner cache e2e', () => {
  it(
    'partner-cache-cleanup',
    async () => {
      await runE2ECase({
        // 清理统计检查实际汇总和无候选项状态，不含统计失败、加载过程和日期排序。
        acceptance: [
          'SET-GENERAL-004-AC1',
          'SET-GENERAL-004-AC2',
          'SET-GENERAL-004-AC3',
          'SET-GENERAL-004-AC4',
          'SET-GENERAL-004-AC5',
          'SET-GENERAL-004-AC6',
          'SET-GENERAL-004-AC7',
          // 选中后同步删除历史和备份，未选中时按字节保留。回退、草稿和运行互斥另验。
          'SET-GENERAL-004-AC8',
          'SET-GENERAL-004-AC9'
        ],
        caseId: 'partner-cache-cleanup',
        domain: 'settings',
        suite: 'general',
        description:
          '真实 AI 产生的资源和修改历史按伙伴、目录和日期清理，聊天、实际文件及其他伙伴保留。',
        fixtures: [],
        serviceMode: 'real',
        execution: 'live',
        runMode: 'single',
        windowMode: 'visible',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: 'partner-cache-cleanup',
            createPartner: false
          })
          const source = path.join(setup.workspace.rootPath, 'keep.md')
          await fs.writeFile(source, 'retain formal file')
          const first = await generateCache(runtime, '缓存清理伙伴 A', setup.env.modelName, source)
          const second = await generateCache(runtime, '缓存清理伙伴 B', setup.env.modelName)
          const sourceAfter = await fs.readFile(source, 'utf8')
          if (sourceAfter.trim() !== 'updated formal file')
            throw new Error('真实工具没有修改正式文件')
          const history = async () =>
            page.evaluate(
              async (partnerId) => (await window.api.aiFileChangeList({ partnerId })).items,
              first.partnerId
            )
          const change = (await history()).find((record) => record.path === source)
          if (!change?.beforeSnapshotPath || !change.previewPath)
            throw new Error('修改未生成可核对的原件和审核材料')
          const materials = [change.beforeSnapshotPath, change.previewPath]
          const original = await Promise.all(materials.map((file) => fs.readFile(file)))
          expect(original[0].toString()).toBe('retain formal file')
          expect(original[1].length).toBeGreaterThan(0)
          await navigateToSettingsSection(page, 'general')
          await page.getByTestId(settingsSelectors.cacheCleanupOpen).click()
          const dialog = page.getByTestId(settingsSelectors.cacheCleanupModal)
          await dialog.waitFor({ state: 'visible' })
          const dateInput = page.getByTestId(settingsSelectors.cacheCutoffDate)
          const defaultDate = await dateInput.inputValue()
          const waitForPreview = async () => {
            await page.waitForFunction(
              (selector) =>
                document.querySelector(`[data-testid="${selector}"]`)?.getAttribute('aria-busy') ===
                'false',
              settingsSelectors.cachePreviewList
            )
          }
          await waitForPreview()
          const quickOptionCount = await dialog
            .locator(`[data-testid^="${settingsSelectors.cacheQuickDatePrefix}-"]`)
            .count()
          await page.getByTestId(settingsSelectors.cachePartnerSelect).click()
          const dropdown = page.locator('.ant-select-dropdown:not(.ant-select-dropdown-hidden)')
          const animatedOptionCount = await dropdown.locator('.nc-partner-avatar-animated').count()
          await dropdown.getByText('全部伙伴', { exact: true }).click()
          const allPartnerOpenDisabled = await page
            .getByTestId(`${settingsSelectors.cacheOpenPrefix}-assets`)
            .isDisabled()
          await page.getByTestId(settingsSelectors.cachePartnerSelect).click()
          await page
            .locator('.ant-select-dropdown')
            .getByText('缓存清理伙伴 A', { exact: true })
            .click()
          await waitForPreview()
          const selectedAvatar = await page
            .getByTestId(settingsSelectors.cachePartnerSelect)
            .getByRole('img', { name: '缓存清理伙伴 A', exact: true })
            .count()
          const totalSize = async () =>
            await Promise.all(
              ['assets', 'file-changes'].map((category) =>
                page
                  .getByTestId(`${settingsSelectors.cacheCategorySizePrefix}-${category}`)
                  .innerText()
              )
            )
          const initialSizes = await totalSize()
          await runtime.captureScreenshot({
            name: 'partner-cache-default-date',
            message: '截止日期默认当天，伙伴头像与实际总占用正常显示。'
          })
          await page.getByTestId(`${settingsSelectors.cacheQuickDatePrefix}-7`).click()
          await waitForPreview()
          const sevenDays = await dateInput.inputValue()
          const sevenDaySizes = await totalSize()
          await page.getByTestId(`${settingsSelectors.cacheQuickDatePrefix}-30`).click()
          await waitForPreview()
          const thirtyDays = await dateInput.inputValue()
          const thirtyDaySizes = await totalSize()
          const cutoffEmptyText = await page
            .getByTestId(settingsSelectors.cachePreviewTable)
            .innerText()
          await runtime.captureScreenshot({
            name: 'partner-cache-date-filter',
            message: '日期筛选排除近期数据时，分类仍显示实际总占用和对应伙伴动画头像。'
          })
          const originalSize = await page.evaluate(() => ({
            width: innerWidth,
            height: innerHeight
          }))
          const windowLayouts: boolean[] = []
          for (const height of [720, 640]) {
            await page.setViewportSize({ width: 1100, height })
            await page.waitForTimeout(250)
            const layout = await dialog.locator('.ant-modal-content').boundingBox()
            const footer = await page
              .getByTestId(settingsSelectors.cacheCleanupConfirm)
              .boundingBox()
            windowLayouts.push(
              Boolean(
                layout &&
                footer &&
                layout.y >= 0 &&
                layout.y + layout.height <= height + 1 &&
                footer.y + footer.height <= height + 1
              )
            )
            await runtime.captureScreenshot({
              name: `partner-cache-window-${height}`,
              message: `窗口高度 ${height}px 时保持标题和底部操作区可见。`
            })
          }
          await page.setViewportSize(originalSize)
          for (const category of ['scripts', 'toolresult'])
            await page.getByTestId(`${settingsSelectors.cacheCategoryPrefix}-${category}`).click()
          await dateInput.fill(dayjs().format('YYYY-MM-DD'))
          await dateInput.press('Enter')
          await dialog.getByText('清理内容', { exact: true }).click()
          const clean = page.getByTestId(settingsSelectors.cacheCleanupConfirm)
          await page.waitForFunction(
            (selector) =>
              Boolean(
                (document.querySelector(`[data-testid="${selector}"]`) as HTMLButtonElement)
                  ?.disabled
              ),
            settingsSelectors.cacheCleanupConfirm
          )
          const excludesToday = await clean.isDisabled()
          await dateInput.fill(dayjs().add(1, 'day').format('YYYY-MM-DD'))
          await dateInput.press('Enter')
          await dialog.getByText('清理内容', { exact: true }).click()
          await clean.waitFor({ state: 'visible' })
          await page.waitForFunction(
            (selector) =>
              !(document.querySelector(`[data-testid="${selector}"]`) as HTMLButtonElement)
                ?.disabled,
            settingsSelectors.cacheCleanupConfirm
          )
          await waitForPreview()
          const preview = await page.evaluate(
            async ({ partnerId, before }) =>
              window.api.partnerCachePreview({
                partnerIds: [partnerId],
                categories: ['assets', 'file-changes'],
                before
              }),
            { partnerId: first.partnerId, before: dayjs().add(1, 'day').startOf('day').valueOf() }
          )
          const directoryBytes = async (directory: string): Promise<number> => {
            const entries = await fs.readdir(directory, { withFileTypes: true })
            return (
              await Promise.all(
                entries.map(async (entry) => {
                  const file = path.join(directory, entry.name)
                  return entry.isDirectory()
                    ? directoryBytes(file)
                    : entry.isFile()
                      ? (await fs.stat(file)).size
                      : 0
                })
              )
            ).reduce((sum, bytes) => sum + bytes, 0)
          }
          const diskTotals = await Promise.all(
            ['assets', 'file-changes'].map(async (category) => ({
              category,
              bytes: await directoryBytes(
                path.join(runtime.userDataDir, 'partners', first.partnerId, 'runtime', category)
              )
            }))
          )
          const totalsMatchDisk =
            preview.success &&
            diskTotals.every(
              (total) =>
                preview.totals.find((item) => item.category === total.category)?.bytes ===
                total.bytes
            )
          const candidateBytesMatchTotal =
            preview.rows.reduce((sum, row) => sum + row.bytes, 0) ===
            diskTotals.reduce((sum, item) => sum + item.bytes, 0)
          const previewText = await page
            .getByTestId(settingsSelectors.cachePreviewTable)
            .innerText()
          const description = await dialog.innerText()
          await page.getByTestId(`${settingsSelectors.cacheOpenPrefix}-assets`).click()
          const signals = await runtime.collectSignals()
          const cancelConfirmation = await openNativeConfirmation(
            runtime,
            clean,
            '清理这些缓存数据？'
          )
          await dismissNativeConfirmation(cancelConfirmation, 'cancel', '清理')
          const retainedAfterCancel = await exists(first.file)
          await runtime.captureScreenshot({
            name: 'partner-cache-cleanup',
            message: '伙伴缓存管理展示目录入口、日期汇总和清理范围。'
          })
          // 只清临时资源，确认未选的历史记录及其文件仍然匹配。
          const historyCategory = page.getByTestId(
            settingsSelectors.cacheCategoryPrefix + '-file-changes'
          )
          await historyCategory.click()
          const assetsOnly = await openNativeConfirmation(runtime, clean, '清理这些缓存数据？')
          await dismissNativeConfirmation(assetsOnly, 'confirm', '清理')
          await expect.poll(() => exists(first.file)).toBe(false)
          await waitForPreview()
          await expect.poll(() => clean.isDisabled()).toBe(true)
          expect((await history()).some((record) => record.id === change.id)).toBe(true)
          for (const [index, file] of materials.entries())
            expect((await fs.readFile(file)).equals(original[index])).toBe(true)
          await historyCategory.click()
          await expect.poll(() => clean.isEnabled()).toBe(true)
          const confirmation = await openNativeConfirmation(runtime, clean, '清理这些缓存数据？')
          await dismissNativeConfirmation(confirmation, 'confirm', '清理')
          await page.waitForFunction(
            (selector) =>
              Boolean(
                (document.querySelector(`[data-testid="${selector}"]`) as HTMLButtonElement)
                  ?.disabled
              ),
            settingsSelectors.cacheCleanupConfirm
          )
          const opened = await page.evaluate(
            async (id) => window.api.partnerOpen({ partnerId: id, limit: 50 }),
            first.partnerId
          )
          return {
            description,
            previewText,
            defaultDate,
            quickOptionCount,
            animatedOptionCount,
            selectedAvatar,
            initialSizes,
            sevenDays,
            sevenDaySizes,
            thirtyDays,
            thirtyDaySizes,
            cutoffEmptyText,
            totalsMatchDisk,
            candidateBytesMatchTotal,
            smallWindowFits: windowLayouts.every(Boolean),
            excludesToday,
            retainedAfterCancel,
            removed: !(await exists(first.file)),
            otherRetained: await exists(second.file),
            sourceRetained: (await fs.readFile(source, 'utf8')) === sourceAfter,
            messagesRetained: opened.messages.length > 0,
            partnerRetained: Boolean(opened.partner),
            allPartnerOpenDisabled,
            historyDeleted: (await history()).length === 0,
            materialsDeleted: (await Promise.all(materials.map(exists))).every(
              (present) => !present
            ),
            openedDirectory: signals.ipcInvokeEntries.some(
              (entry) => entry.name === 'partnerCacheOpenDirectory'
            ),
            completed: first.completed && second.completed
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.description.includes('清理伙伴的缓存数据') &&
              result.description.includes('工作目录文件等不会被删除') &&
              ['scripts', 'toolresult', 'assets', 'file-changes'].every((text) =>
                result.description.includes(text)
              ) &&
              !result.description.includes('查看修改前版本') &&
              result.previewText.includes('附件与临时资源') &&
              result.excludesToday &&
              result.defaultDate === dayjs().format('YYYY-MM-DD') &&
              result.quickOptionCount === 2 &&
              result.sevenDays === dayjs().subtract(7, 'day').format('YYYY-MM-DD') &&
              result.thirtyDays === dayjs().subtract(30, 'day').format('YYYY-MM-DD') &&
              result.animatedOptionCount === 2 &&
              result.selectedAvatar === 1 &&
              result.initialSizes.every((text) => text !== '0 B') &&
              JSON.stringify(result.initialSizes) === JSON.stringify(result.sevenDaySizes) &&
              JSON.stringify(result.initialSizes) === JSON.stringify(result.thirtyDaySizes) &&
              result.cutoffEmptyText.includes('已有缓存') &&
              result.totalsMatchDisk &&
              result.candidateBytesMatchTotal &&
              result.smallWindowFits &&
              result.allPartnerOpenDisabled &&
              result.openedDirectory,
            {
              name: 'partner-cache-ui-and-cutoff',
              message:
                '缓存入口、目录说明、日期筛选、资源类型汇总与打开目录符合 SET-GENERAL-004-AC1/AC2/AC3/AC5，并部分验证 AC4 的无候选禁用。',
              data: result
            }
          )
          await runtime.assertThat(
            result.retainedAfterCancel &&
              result.removed &&
              result.otherRetained &&
              result.sourceRetained &&
              result.messagesRetained &&
              result.partnerRetained &&
              result.historyDeleted &&
              result.materialsDeleted &&
              result.completed,
            {
              name: 'partner-cache-cleanup-preserves-chat-and-other-partners',
              message: '取消不删，按目录清理资源及历史，保护聊天、伙伴、未选历史及工作目录。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
