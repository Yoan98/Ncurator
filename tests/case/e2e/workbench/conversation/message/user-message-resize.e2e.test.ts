import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { startLocalChat, disableHostNotifications } from '../../../../../harness/e2e/localChat'
import {
  createPartnerThroughWorkbenchUi,
  getWorkbenchPrefixLocator,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('user-message-resize', async () => {
  await runE2ECase({
    caseId: 'user-message-resize',
    domain: 'workbench',
    suite: 'conversation',
    groups: ['message'],
    // 内容面板开合改变可用宽度，不覆盖审批卡替代输入区。
    requirement: 'WB-SESSION-015',
    description: '开关内容面板改变对话宽度，按实际行数折叠长消息，切换伙伴重置展开状态。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '仅由本机模型提供固定回复，布局、滚动和切换通过真实窗口检查。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '窗口测试伙伴')
      const toggle = page.getByTestId(workbenchSelectors.contentPanelToggle)
      await (
        await runtime.electronApp.browserWindow(page)
      ).evaluate((win) => win.setSize(1400, 800))
      await toggle.click()
      chat.reply('收到完整段落')
      await sendWorkbenchMessage(page, '这是用于排版检查的文字。'.repeat(21))
      await page.getByText('收到完整段落', { exact: true }).first().waitFor({ timeout: 10000 })
      const fold = getWorkbenchPrefixLocator(page, workbenchSelectors.userMessageFoldTogglePrefix)
      const height = () =>
        page
          .getByTestId(workbenchSelectors.userMessageReferences)
          .first()
          .evaluate((el) => el.scrollHeight)
      await expect.poll(height).toBeGreaterThan(168)
      const expanded = () => fold.getAttribute('aria-expanded', { timeout: 4000 })
      await expect.poll(expanded).toBe('false')
      const timeline = page.getByTestId(workbenchSelectors.timeline)
      const compact = () => timeline.getAttribute('data-compact', { timeout: 4000 })
      const labels = timeline.locator('.nc-message-timeline-label')
      await expect.poll(compact).toBe('true')
      expect(await labels.count()).toBe(0)
      await timeline.getByRole('button', { name: '今天', exact: true }).hover()
      await page.getByRole('tooltip').filter({ hasText: '今天' }).waitFor({ timeout: 3000 })
      await toggle.click()
      await expect.poll(height).toBeLessThanOrEqual(168)
      await expect.poll(() => fold.count()).toBe(0)
      await expect.poll(compact).toBe('false')
      expect(await labels.innerText()).toBe('今天')
      await toggle.click()
      await expect.poll(compact).toBe('true')
      await expect.poll(expanded).toBe('false')
      const gap = () =>
        page
          .locator('.nc-document-scroll')
          .evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
      await expect.poll(gap).toBeLessThan(2)
      for (const state of ['true', 'false', 'true']) {
        await fold.click()
        await expect.poll(expanded).toBe(state)
        await expect.poll(gap).toBeLessThan(2)
      }
      await fold.click()
      await sendWorkbenchMessage(page, '继续分段输出')
      await expect.poll(chat.waiting).toBe(1)
      const stream = chat.beginText('首段内容\n\n' + '段落内容。\n\n'.repeat(50))
      await page.getByText('首段内容', { exact: true }).first().waitFor({ timeout: 6000 })
      const area = page.locator('.nc-document-scroll')
      await area.hover()
      await page.mouse.wheel(0, -4000)
      await expect.poll(gap).toBeGreaterThan(200)
      await fold.click()
      await expect.poll(expanded).toBe('true')
      stream.append('后续段落\n\n')
      await page.getByText('后续段落', { exact: true }).first().waitFor({ timeout: 6000 })
      expect(await gap()).toBeGreaterThan(200)
      stream.finish('stop')
      await page
        .getByRole('button', { name: '终止本次运行', exact: true })
        .waitFor({ state: 'hidden', timeout: 5000 })
      await createPartnerThroughWorkbenchUi(page, '短消息伙伴')
      await expect.poll(() => fold.count()).toBe(0)
      await getWorkbenchPrefixLocator(page, workbenchSelectors.partnerItemPrefix)
        .filter({ hasText: '窗口测试伙伴' })
        .click()
      if (!(await page.getByTestId(workbenchSelectors.contentPanelShell).isVisible()))
        await toggle.click()
      return await expanded()
    },
    assert: async (state) => {
      expect(state).toBe('false')
    }
  })
}, 60000)
