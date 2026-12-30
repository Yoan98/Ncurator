import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import {
  ensureWorkbenchContentPanelExpanded,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('side-chat-composer-layout', async () => {
  await runE2ECase({
    caseId: 'side-chat-composer-layout',
    domain: 'workbench',
    suite: 'conversation',
    groups: ['scope'],
    requirement: 'WB-PANEL-001',
    description: '侧边聊天空态与输入时均显示 AI 提示，主对话有消息时两侧输入框和提示对齐。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '本机模型固定回复仅用于进入主对话底部输入布局，验证真实窗口排版。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '输入区对齐伙伴')
      await (
        await runtime.electronApp.browserWindow(page)
      ).evaluate((win) => win.setSize(1600, 900))
      chat.reply('收到排版检查')
      await sendWorkbenchMessage(page, '检查输入区对齐')
      await page.getByText('收到排版检查', { exact: true }).waitFor({ timeout: 10000 })
      await ensureWorkbenchContentPanelExpanded(page)
      await page.getByTestId('workbench-new-tab-chat').click()
      const side = page.getByTestId('side-chat')
      const main = page.getByTestId(workbenchSelectors.composerShell)
      const notice = '内容由 AI 生成，请注意甄别'
      await side.getByText(notice, { exact: true }).waitFor({ state: 'visible' })
      await main.getByText(notice, { exact: true }).waitFor({ state: 'visible' })

      const alignment = async () => {
        const [mainInput, sideInput, mainNotice, sideNotice] = await Promise.all([
          main.getByTestId(workbenchSelectors.referenceField).boundingBox(),
          side.getByTestId(workbenchSelectors.referenceField).boundingBox(),
          main.getByText(notice, { exact: true }).boundingBox(),
          side.getByText(notice, { exact: true }).boundingBox()
        ])
        if (!mainInput || !sideInput || !mainNotice || !sideNotice) return Infinity
        return Math.max(
          Math.abs(mainInput.y - sideInput.y),
          Math.abs(mainInput.height - sideInput.height),
          Math.abs(mainNotice.y - sideNotice.y)
        )
      }
      // 两个面板的边框及像素取整允许 1px 差异。
      await expect.poll(alignment).toBeLessThanOrEqual(1)
      await main.getByTestId(workbenchSelectors.input).fill('主对话草稿')
      await side.getByTestId(workbenchSelectors.input).fill('侧边聊天草稿')
      await expect.poll(alignment).toBeLessThanOrEqual(1)
      await runtime.captureScreenshot({
        name: 'side-chat-composer-alignment',
        message: '主对话与侧边聊天的输入框及 AI 内容提示纵向对齐。'
      })
      return {
        alignment: await alignment(),
        mainNotice: await main.getByText(notice).isVisible(),
        sideNotice: await side.getByText(notice).isVisible()
      }
    },
    assert: async (result) => {
      expect(result.alignment).toBeLessThanOrEqual(1)
      expect(result.mainNotice).toBe(true)
      expect(result.sideNotice).toBe(true)
    }
  })
}, 60000)
