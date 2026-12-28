import { it, expect } from 'vitest'
import { settingsSelectors } from '../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../harness/e2e/run-e2e-case'
import { startLocalChat, disableHostNotifications } from '../../../harness/e2e/localChat'
import { navigateToSettingsSection } from '../../../harness/e2e/settings'
import {
  sendWorkbenchMessage,
  workbenchSelectors,
  navigateToWorkbench
} from '../../../harness/e2e/workbench'

it('keep-awake-running', async () => {
  await runE2ECase({
    caseId: 'keep-awake-running',
    domain: 'settings',
    suite: 'general',
    // Single running task and question wait. Physical sleep and concurrent jobs are separate.
    acceptance: ['SET-GENERAL-010-AC2', 'SET-GENERAL-010-AC3'],
    description: '运行时切换防休眠，等待提问时释放，回答后重新申请，取消后释放。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason:
      '本机模型控制提问和等待。在 Electron 电源 API 边界记录申请和释放，不实际改变系统电源状态。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '常亮伙伴')
      const observer = await runtime.electronApp.evaluateHandle(({ powerSaveBlocker }) => {
        const events: string[] = []
        let next = 0
        powerSaveBlocker.start = (kind) => {
          events.push(kind)
          return next++
        }
        powerSaveBlocker.stop = (id) => {
          events.push('stop-' + id)
          return true
        }
        return () => events
      })
      const activity = () => observer.evaluate((read) => read())
      await sendWorkbenchMessage(page, '等待确认颜色')
      await expect.poll(chat.waiting).toBe(1)
      await navigateToSettingsSection(page, 'general')
      const toggle = page.getByTestId(settingsSelectors.keepScreenOnSwitch)
      expect(await toggle.isChecked()).toBe(false)
      expect(await activity()).toEqual([])
      await toggle.click()
      const request = 'prevent-display-sleep'
      await expect.poll(activity).toEqual([request])
      await toggle.click()
      await expect.poll(activity).toEqual([request, 'stop-0'])
      await toggle.click()
      await expect.poll(activity).toHaveLength(3)
      await navigateToWorkbench(page)
      chat.reply({
        tool: 'ask_user_question',
        args: {
          questions: [
            { question: '使用哪种颜色？', options: [{ label: '绿色' }], multiSelect: false }
          ]
        }
      })
      const card = page.getByTestId(workbenchSelectors.humanQuestionCard)
      await card.waitFor({ timeout: 9000 })
      await expect.poll(chat.waiting).toBe(1)
      expect(await activity()).toEqual([request, 'stop-0', request])
      chat.reply('等待选择')
      await expect.poll(activity, { timeout: 5000 }).toEqual([request, 'stop-0', request, 'stop-1'])
      await card
        .getByTestId(/^workbench-human-question-option-/)
        .filter({ hasText: '绿色' })
        .click()
      await card.getByTestId(workbenchSelectors.humanQuestionSubmit).click()
      await expect.poll(chat.waiting).toBe(1)
      await expect.poll(activity).toHaveLength(5)
      await page.getByTestId(workbenchSelectors.sendButton).click()
      await expect.poll(activity).toHaveLength(6)
      return await activity()
    },
    assert: async (events) => {
      expect(events.slice(-2)).toEqual(['prevent-display-sleep', 'stop-2'])
    }
  })
}, 60000)
