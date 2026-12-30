import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import {
  ensureWorkbenchContentPanelExpanded,
  getWorkbenchPrefixLocator,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('side-chat-quotes', async () => {
  await runE2ECase({
    caseId: 'side-chat-quotes',
    domain: 'workbench',
    suite: 'conversation',
    groups: ['scope'],
    requirement: 'WB-PANEL-001',
    description: '主对话选文进入当前选中的侧边聊天，侧边选文加入当前对话并可回到原文。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '本机模型只提供可选中的固定回复，选区和草稿行为走真实界面。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '选区引用伙伴')
      const mainAnswer = '这段来自主对话'
      const sideAnswer = '这段来自侧边聊天'
      chat.reply(mainAnswer)
      await sendWorkbenchMessage(page, '准备主对话原文')
      const mainSource = page.getByText(mainAnswer, { exact: true })
      await mainSource.waitFor({ state: 'visible' })
      const side = page.getByTestId('side-chat')
      const mainComposer = page.getByTestId(workbenchSelectors.composerShell)
      const sideComposer = side.getByTestId(workbenchSelectors.referenceField)
      const toolbar = page.locator('.nc-ask-bar')
      const tabs = getWorkbenchPrefixLocator(page, workbenchSelectors.resourceTabPrefix)
      const addSide = page.getByTestId('workbench-new-tab-chat')
      await ensureWorkbenchContentPanelExpanded(page)
      await addSide.click()
      await side.waitFor({ state: 'visible' })
      const first = tabs.first()
      await page.getByTestId(workbenchSelectors.resourceTabAddButton).click()
      await addSide.waitFor({ state: 'visible' })
      await mainSource.click({ clickCount: 3 })
      await expect.poll(() => toolbar.getByRole('button').count()).toBe(1)

      await addSide.click()
      await side.waitFor({ state: 'visible' })
      await mainSource.click({ clickCount: 3 })
      await expect.poll(() => toolbar.getByRole('button').count()).toBe(2)
      await toolbar.getByRole('button', { name: '添加到侧边聊天', exact: true }).click()
      const mainQuote = sideComposer.getByRole('button', { name: mainAnswer, exact: true })
      await mainQuote.waitFor({ state: 'visible' })
      expect(await mainComposer.getByText(mainAnswer, { exact: true }).count()).toBe(0)
      expect(await tabs.count()).toBe(2)

      await first.locator('button[aria-haspopup="menu"]').click()
      await mainQuote.waitFor({ state: 'hidden' })
      await tabs.nth(1).locator('button[aria-haspopup="menu"]').click()
      await mainQuote.waitFor({ state: 'visible' })
      chat.reply(sideAnswer)
      const input = side.getByTestId(workbenchSelectors.input)
      await input.fill('准备侧边聊天原文')
      await side.getByTestId(workbenchSelectors.sendButton).click()
      const sideSource = side.getByText(sideAnswer, { exact: true })
      await sideSource.click({ clickCount: 3 })
      await expect.poll(() => toolbar.getByRole('button').count()).toBe(1)
      await toolbar.getByRole('button', { name: '添加到对话', exact: true }).click()
      await sideComposer.getByRole('button', { name: sideAnswer, exact: true }).hover()
      await page.getByRole('button', { name: `“${sideAnswer}”`, exact: true }).click()
      await expect.poll(() => page.evaluate(() => CSS.highlights.has('nc-quote'))).toBe(true)
      return await mainComposer.getByText(sideAnswer, { exact: true }).count()
    },
    assert: async (mainQuoteCount) => {
      expect(mainQuoteCount).toBe(0)
    }
  })
}, 60000)
