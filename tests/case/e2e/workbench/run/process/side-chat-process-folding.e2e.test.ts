import { expect, it } from 'vitest'
import type { Locator } from 'playwright'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import {
  ensureWorkbenchContentPanelExpanded,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const testIdPrefix = (prefix: string) => `[data-testid^="${prefix}-"]`

const processStyle = (element: Locator) =>
  element.evaluate((node) => {
    const style = getComputedStyle(node)
    const arrow = node.querySelector('svg:last-child')?.getBoundingClientRect()
    return {
      color: style.color,
      fontSize: style.fontSize,
      lineHeight: style.lineHeight,
      arrow: arrow?.width
    }
  })

it('side-chat-process-folding', async () => {
  await runE2ECase({
    caseId: 'side-chat-process-folding',
    domain: 'workbench',
    suite: 'run',
    groups: ['process'],
    requirement: 'WB-COMPOSER-009',
    description: '侧边聊天与主对话的过程标题和活动样式一致，结束后收起，可逐层展开。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '固定一次计划更新，并控制最终回复到达时机，用于验证真实窗口的过程折叠。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '过程折叠伙伴')
      const plan = { tool: 'update_plan', args: { plan: [{ title: '核对记录', status: 'doing' }] } }
      chat.reply(plan)
      chat.reply('主对话的正式回复')
      await sendWorkbenchMessage(page, '检查主对话的过程样式')
      const main = page.getByTestId(workbenchSelectors.messageList)
      await main.getByText('主对话的正式回复', { exact: true }).waitFor({ state: 'visible' })
      const processToggle = testIdPrefix(workbenchSelectors.assistantProcessTogglePrefix)
      const activity = 'details[data-activity-group="update_plan"]'
      const mainToggle = main.locator(processToggle)
      const mainActivity = main.locator(activity)
      const readDuration = (toggle: Locator) =>
        toggle.locator(testIdPrefix(workbenchSelectors.assistantRunDurationPrefix)).innerText()
      await expect.poll(() => mainToggle.getAttribute('aria-expanded')).toBe('false')

      await ensureWorkbenchContentPanelExpanded(page)
      await page.getByTestId('workbench-new-tab-chat').click()
      const side = page.getByTestId('side-chat')
      const sideToggle = side.locator(processToggle)
      const sideActivity = side.locator(activity)
      chat.reply(plan)
      await side.getByTestId(workbenchSelectors.input).fill('检查侧边聊天的过程折叠')
      await side.getByTestId(workbenchSelectors.sendButton).click()
      await expect.poll(chat.waiting).toBe(1)
      await sideActivity.waitFor({ state: 'visible' })
      await expect.poll(() => readDuration(sideToggle)).toMatch(/^已处理/)
      const activeDuration = await readDuration(sideToggle)
      await expect.poll(() => readDuration(sideToggle)).not.toBe(activeDuration)
      await sideToggle.click()
      await sideActivity.waitFor({ state: 'hidden' })
      await sideToggle.click()
      await sideActivity.waitFor({ state: 'visible' })

      chat.reply('侧边聊天的正式回复')
      const sideAnswer = side.getByText('侧边聊天的正式回复', { exact: true })
      await sideAnswer.waitFor({ state: 'visible' })
      await expect.poll(() => readDuration(sideToggle)).toMatch(/^用时/)
      await expect.poll(() => sideToggle.getAttribute('aria-expanded')).toBe('false')
      await sideActivity.waitFor({ state: 'hidden' })
      const duration = await readDuration(sideToggle)
      expect(await processStyle(sideToggle)).toEqual(await processStyle(mainToggle))

      await mainToggle.click()
      await sideToggle.click()
      const sideHeading = sideActivity.locator('summary')
      await sideHeading.waitFor({ state: 'visible' })
      expect(await processStyle(sideHeading)).toEqual(
        await processStyle(mainActivity.locator('summary'))
      )
      expect(await sideActivity.getAttribute('open')).toBeNull()
      await sideHeading.click()
      await expect.poll(() => sideActivity.getAttribute('open')).not.toBeNull()
      await runtime.captureScreenshot({
        name: 'side-chat-process-folding',
        message: '主对话与侧边聊天的用时标题和活动行使用一致的样式。'
      })
      await sideToggle.click()
      await sideActivity.waitFor({ state: 'hidden' })
      expect(await mainToggle.getAttribute('aria-expanded')).toBe('true')
      expect(await readDuration(sideToggle)).toBe(duration)
      return await sideAnswer.isVisible()
    },
    assert: async (answerVisible) => {
      expect(answerVisible).toBe(true)
    }
  })
}, 60000)
