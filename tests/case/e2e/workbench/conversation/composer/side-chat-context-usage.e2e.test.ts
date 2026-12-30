import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import {
  ensureWorkbenchContentPanelExpanded,
  getWorkbenchPrefixLocator,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('side-chat-context-usage', async () => {
  await runE2ECase({
    caseId: 'side-chat-context-usage',
    domain: 'workbench',
    suite: 'conversation',
    groups: ['composer'],
    requirement: 'WB-COMPOSER-008',
    description: '侧边聊天显示继承的上下文，发送后只更新本标签的用量，切换标签后分别显示。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '本机模型固定回复不返回 token 统计，验证估算和标签隔离。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '侧边用量伙伴')
      chat.reply('主对话可继承的回答')
      await sendWorkbenchMessage(page, '准备一轮主对话作为侧边聊天的继承历史')
      await page.getByText('主对话可继承的回答', { exact: true }).waitFor({ state: 'visible' })
      await ensureWorkbenchContentPanelExpanded(page)
      const addSide = page.getByTestId('workbench-new-tab-chat')
      await addSide.click()
      const side = page.getByTestId('side-chat')
      const ring = side.getByTestId(workbenchSelectors.contextRing)
      const tooltip = page.getByRole('tooltip').filter({ hasText: '上下文用量' })
      const readTokens = async () => {
        const text = await tooltip.getByText(/\d+\s*\/\s*[\d,]+ tokens/u).innerText()
        return Number(text.split('/')[0].replace(/\D/g, ''))
      }
      await ring.hover()
      const before = await readTokens()
      expect(before).toBeGreaterThan(0)
      const sideReply = '侧边聊天这轮给出独立回复'
      chat.reply(sideReply)
      await side
        .getByTestId(workbenchSelectors.input)
        .fill('这是侧边聊天额外的上下文。'.repeat(120))
      await side.getByTestId(workbenchSelectors.sendButton).click()
      await side.getByText(sideReply, { exact: true }).waitFor({ state: 'visible' })
      await ring.hover()
      await expect.poll(readTokens).toBeGreaterThan(before)
      const after = await readTokens()

      await page.getByTestId(workbenchSelectors.resourceTabAddButton).click()
      await addSide.click()
      await ring.hover()
      expect(await readTokens()).toBe(before)
      await getWorkbenchPrefixLocator(page, workbenchSelectors.resourceTabPrefix)
        .first()
        .locator('button[aria-haspopup="menu"]')
        .click()
      await ring.hover()
      return { before, after, restored: await readTokens() }
    },
    assert: async ({ before, after, restored }) => {
      expect(after).toBeGreaterThan(before)
      expect(restored).toBe(after)
    }
  })
}, 60000)
