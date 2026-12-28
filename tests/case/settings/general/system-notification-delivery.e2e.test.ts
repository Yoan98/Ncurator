import { expect, it } from 'vitest'
import { runE2ECase } from '../../../harness/e2e/run-e2e-case'
import { settingsSelectors } from '../../../../src/renderer/src/testing/selectors'
import { navigateToSettingsSection } from '../../../harness/e2e/settings'
import { startLocalChat } from '../../../harness/e2e/localChat'
import {
  navigateToWorkbench,
  createPartnerThroughWorkbenchUi,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../harness/e2e/workbench'

it('system-notification-delivery', async () => {
  await runE2ECase({
    caseId: 'system-notification-delivery',
    domain: 'settings',
    suite: 'general',
    acceptance: [
      // Capture completion, failure and cancellation. Startup recovery, native banners and icons require separate checks.
      'SET-GENERAL-001-AC2',
      'SET-GENERAL-001-AC3',
      'SET-GENERAL-001-AC6',
      'SET-GENERAL-001-AC4',
      'SET-GENERAL-001-AC7',
      'SET-GENERAL-001-AC8',
      'SET-GENERAL-001-AC5'
    ],
    description: '检查任务通知的次数、标题与状态，系统弹窗本身另验。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason:
      '本机模型控制完成、失败及取消时机，在系统通知边界记录请求，不向用户桌面发送通知。',
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page, electronApp } = runtime
      const sink = await electronApp.evaluateHandle(({ Notification }) => {
        const notices: Electron.Notification[] = []
        let available = true
        Notification.isSupported = () => available
        Notification.prototype.show = function () {
          notices.push(this)
        }
        return {
          setAvailable: (value: boolean) => {
            available = value
          },
          click: (i: number) => {
            notices[i].emit('click')
          },
          read: () => notices.map((n) => ({ title: n.title, body: n.body }))
        }
      })
      const partner = '本地通知伙伴'
      const chat = await startLocalChat(runtime, partner)
      const notices = () => sink.evaluate((s) => s.read())
      chat.reply('本机完成标记')
      await sendWorkbenchMessage(page, '完成任务')
      await expect
        .poll(notices, { timeout: 12000 })
        .toEqual([{ title: partner, body: '任务已完成' }])
      chat.reply({ error: 401 })
      await sendWorkbenchMessage(page, '失败任务')
      await expect.poll(notices, { timeout: 12000 }).toHaveLength(2)
      await sendWorkbenchMessage(page, '取消任务')
      await expect.poll(chat.waiting, { timeout: 12000 }).toBe(1)
      await page.getByTestId(workbenchSelectors.sendButton).click()
      await expect.poll(notices, { timeout: 12000 }).toHaveLength(3)
      await expect.poll(chat.waiting).toBe(0)
      await createPartnerThroughWorkbenchUi(page, '切换目标')
      const answer = page.getByText('本机完成标记', { exact: true }).first()
      await answer.waitFor({ state: 'hidden' })
      await sink.evaluate((s) => s.click(0))
      await answer.waitFor({ timeout: 6000 })

      chat.reply({
        tool: 'ask_user_question',
        args: {
          questions: [
            {
              question: '封面选择什么颜色？',
              options: [{ label: '蓝色', recommended: true }],
              multiSelect: false
            }
          ]
        }
      })
      await sendWorkbenchMessage(page, '确认封面颜色')
      const card = page.getByTestId(workbenchSelectors.humanQuestionCard)
      await card.waitFor({ timeout: 10000 })
      await expect.poll(notices).toHaveLength(4)
      await createPartnerThroughWorkbenchUi(page, '另一个伙伴')
      await card.waitFor({ state: 'hidden' })
      await sink.evaluate((s) => s.click(3))
      await card.waitFor({ timeout: 6000 })
      expect(await card.innerText()).toContain('封面选择什么颜色')
      await sink.evaluate((s) => s.setAvailable(false))
      await expect.poll(chat.waiting).toBe(1)
      chat.reply('等待选择颜色')
      await page.getByText('等待选择颜色', { exact: true }).first().waitFor({ timeout: 5000 })
      await card
        .getByTestId(/^workbench-human-question-option-/)
        .filter({ hasText: '蓝色' })
        .click({ timeout: 4000 })
      await card.getByTestId(workbenchSelectors.humanQuestionSubmit).click({ timeout: 4000 })
      await expect.poll(chat.waiting).toBe(1)
      chat.reply('通知关闭后已完成')
      await page.getByText('通知关闭后已完成', { exact: true }).first().waitFor({ timeout: 7000 })
      await expect.poll(notices).toHaveLength(4)
      await navigateToSettingsSection(page, 'general')
      const toggle = page.getByTestId(settingsSelectors.systemNotificationsSwitch)
      await toggle.click()
      await expect.poll(() => toggle.isChecked()).toBe(false)
      await sink.evaluate((s) => s.setAvailable(true))
      await navigateToWorkbench(page)
      chat.reply('已静默完成')
      await sendWorkbenchMessage(page, '关闭通知后再次运行')
      await page.getByText('已静默完成', { exact: true }).first().waitFor({ timeout: 7000 })
      return await notices()
    },
    assert: async (result) => {
      expect(result.map((n) => n.body)).toEqual([
        '任务已完成',
        '任务失败',
        '任务已取消',
        '需要你的回答'
      ])
      expect(result.every((n) => n.title === '本地通知伙伴')).toBe(true)
    }
  })
}, 90000)
