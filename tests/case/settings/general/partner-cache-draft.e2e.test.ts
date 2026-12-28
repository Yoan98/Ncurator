import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import dayjs from 'dayjs'
import { expect, it } from 'vitest'
import { settingsSelectors } from '../../../../src/renderer/src/testing/selectors'
import {
  dismissNativeConfirmation,
  openNativeConfirmation
} from '../../../harness/e2e/nativeConfirm'
import { runE2ECase } from '../../../harness/e2e/run-e2e-case'
import { navigateToSettingsSection } from '../../../harness/e2e/settings'
import {
  createPartnerThroughWorkbenchUi,
  navigateToWorkbench,
  workbenchSelectors
} from '../../../harness/e2e/workbench'

it('partner-cache-draft', async () => {
  await runE2ECase({
    caseId: 'partner-cache-draft',
    domain: 'settings',
    suite: 'general',
    // 核对草稿保护、预览后出现的目录链接和原窗口重试，运行互斥和其他非法范围另验。
    acceptance: ['SET-GENERAL-004-AC9', 'SET-GENERAL-004-AC10'],
    description: '草稿附件受保护，移除后清理遇到目录链接应报错，移除链接后可安全重试。',
    fixtures: [],
    serviceMode: 'real',
    execution: 'exclusive',
    runMode: 'single',
    windowMode: 'visible',
    execute: async (runtime) => {
      const { page } = runtime
      await navigateToWorkbench(page, { waitForSessionListText: false })
      const name = '草稿保护'
      await createPartnerThroughWorkbenchUi(page, name)
      const partnerId = await page.evaluate(
        async (name) => (await window.api.partnerList()).find((item) => item.name === name)!.id,
        name
      )
      const draft = () =>
        page.evaluate(async (partnerId) => {
          const { uiState } = await window.api.partnerOpen({ partnerId })
          return uiState?.composer.draft.attachments?.[0]?.path
        }, partnerId)
      const text = '保留草稿附件正文'
      const input = page.getByTestId(workbenchSelectors.input)
      await input.focus()
      await input.evaluate((element, text) => {
        const clipboardData = new DataTransfer()
        clipboardData.items.add(new File([text], '笔记.txt', { type: 'text/plain' }))
        element.dispatchEvent(
          new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData })
        )
      }, text)
      await expect.poll(draft, { timeout: 10000 }).toBeTruthy()
      const file = await fs.realpath((await draft())!)
      const profile = await fs.realpath(runtime.userDataDir)
      if (!file.startsWith(profile + path.sep)) throw new Error('附件不在隔离目录')
      expect(await fs.readFile(file, 'utf8')).toBe(text)

      const dialog = page.getByTestId(settingsSelectors.cacheCleanupModal)
      const clean = page.getByTestId(settingsSelectors.cacheCleanupConfirm)
      const preview = async () => {
        await navigateToSettingsSection(page, 'general')
        await page.getByTestId(settingsSelectors.cacheCleanupOpen).click()
        const date = page.getByTestId(settingsSelectors.cacheCutoffDate)
        await date.fill(dayjs().add(1, 'day').format('YYYY-MM-DD'))
        await date.press('Enter')
        await dialog.getByText('清理内容', { exact: true }).click()
      }
      await preview()
      await dialog.getByText('已跳过 1 项正在使用的数据。').waitFor({ timeout: 8000 })
      expect(await clean.isDisabled()).toBe(true)
      await dialog.locator('.ant-modal-close').click()
      await page.getByTestId(settingsSelectors.backRow).click()
      await page
        .locator(`[data-testid^="${workbenchSelectors.attachmentRemoveButtonPrefix}-"]`)
        .click()
      await expect.poll(draft).toBeUndefined()
      await preview()
      await expect.poll(() => clean.isEnabled()).toBe(true)
      const popup = await openNativeConfirmation(runtime, clean, '清理这些缓存数据？')
      const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'cache-link-'))
      const sentinel = path.join(outside, 'keep.txt')
      const link = path.join(profile, 'partners', partnerId, 'runtime', 'scripts')
      try {
        await fs.writeFile(sentinel, 'keep')
        // 只替换本例新建伙伴的空目录，模拟确认期间发生的外部变化。
        await fs.rmdir(link)
        await fs.symlink(outside, link, process.platform === 'win32' ? 'junction' : 'dir')
        try {
          await popup.getByRole('button', { name: '清理', exact: true }).click()
          await popup.getByText(/缓存目录包含符号链接/).waitFor({ timeout: 8000 })
          expect(await fs.readFile(file, 'utf8')).toBe(text)
          expect(await fs.readFile(sentinel, 'utf8')).toBe('keep')
        } finally {
          await fs.unlink(link)
          await fs.mkdir(link)
        }
        await dismissNativeConfirmation(popup, 'confirm', '清理')
        await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' })
        return { externalRetained: (await fs.readFile(sentinel, 'utf8')) === 'keep' }
      } finally {
        await fs.rm(outside, { recursive: true, force: true })
      }
    },
    assert: async (result, runtime) => {
      await runtime.assertThat(result.externalRetained, {
        name: 'cache-draft-safe-retry',
        message: '草稿占用时跳过，目录链接阻断清理，重试仅移除已解除引用的附件。',
        data: result
      })
    }
  })
}, 90000)
