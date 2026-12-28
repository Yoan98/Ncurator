import { describe, it, expect } from 'vitest'
import { settingsSelectors } from '../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_E2E_TIMEOUT_MS,
  getSettingsLocator,
  navigateToSettingsSection
} from '../../../harness/e2e/settings'

describe('settings system notification e2e', () => {
  it(
    'system-notification-settings',
    async () => {
      await runE2ECase({
        acceptance: [
          'SET-GENERAL-001-AC1',
          'SET-GENERAL-001-AC3',
          'SET-GENERAL-008-AC1',
          'SET-GENERAL-010-AC1',
          'SET-GENERAL-011-AC1',
          'SET-GENERAL-009-AC1',
          'SET-GENERAL-008-AC3'
        ],
        caseId: 'system-notification-settings',
        domain: 'settings',
        suite: 'general',
        description: '通用设置独立保存 AI 通知、任务常亮和 WPS 偏好。',
        fixtures: [],
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          await navigateToSettingsSection(page, 'general')
          const toggle = getSettingsLocator(page, settingsSelectors.systemNotificationsSwitch)
          await toggle.waitFor({ state: 'visible' })
          expect(await getSettingsLocator(page, settingsSelectors.imageGenerationSwitch).count()).toBe(0)
          const computer = getSettingsLocator(page, settingsSelectors.computerUseSwitch)
          const enabled = () => page.evaluate(async () => (await window.api.appSettingsGet()).allowAiComputerUse)
          expect(await computer.isChecked()).toBe(false)
          await computer.click()
          await expect.poll(enabled).toBe(true)
          const display = getSettingsLocator(page, settingsSelectors.keepScreenOnSwitch)
          await display.waitFor({ state: 'visible' })
          expect(await display.getAttribute('aria-label')).toBe('运行时防止系统休眠')
          expect(await page.getByText('馆长运行任务时，让电脑保持唤醒状态。', { exact: true }).isVisible()).toBe(true)
          expect(await display.isChecked()).toBe(false)
          const savedDisplay = () => page.evaluate(async () =>
            (await window.api.appSettingsGet()).keepScreenOnDuringTasks
          )
          await display.click()
          await expect.poll(savedDisplay).toBe(true)
          await expect.poll(() => display.isChecked()).toBe(true)
          const wps = page.getByTestId('settings-office-diff-wps')
          await wps.waitFor({ state: 'visible' })
          expect(await wps.isChecked()).toBe(false)
          await wps.click()
          await expect
            .poll(
              async () =>
                (await page.evaluate(() => window.api.appSettingsGet())).openOfficeDiffInWps
            )
            .toBe(true)
          await wps.click()
          await expect
            .poll(
              async () =>
                (await page.evaluate(() => window.api.appSettingsGet())).openOfficeDiffInWps
            )
            .toBe(false)
          // AC3 只核对关闭状态已保存。系统是否静默还需触发任务并观察通知。
          const initial = await toggle.isChecked()
          await toggle.click()
          await expect.poll(() => page.evaluate(async () =>
            (await window.api.appSettingsGet()).systemNotificationsEnabled
          )).toBe(false)
          const changed = await toggle.isChecked()
          const settingsAfterSave = await page.evaluate(() => window.api.appSettingsGet())
          expect(settingsAfterSave.keepScreenOnDuringTasks).toBe(true)
          expect(settingsAfterSave.allowAiComputerUse).toBe(true)
          await computer.click()
          await expect.poll(enabled).toBe(false)
          await display.click()
          await expect.poll(savedDisplay).toBe(false)
          await expect.poll(() => display.isChecked()).toBe(false)
          await toggle.click()
          return { initial, changed, persisted: settingsAfterSave.systemNotificationsEnabled }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.initial === true && result.changed === false && result.persisted === false,
            {
              name: 'system-notification-toggle-persists',
              message: '关闭系统通知后，开关状态和主进程设置应保持关闭。',
              data: result
            }
          )
        }
      })
    },
    SETTINGS_E2E_TIMEOUT_MS
  )
})
