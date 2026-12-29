import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { SETTINGS_E2E_TIMEOUT_MS, navigateToSettingsSection } from '../../../../harness/e2e/settings'

it('wps-diff-preference', async () => {
  await runE2ECase({
    requirement: 'SET-GENERAL-008',
    caseId: 'wps-diff-preference',
    domain: 'settings',
    suite: 'general',
    description: '差异打开偏好默认关闭，开启后跨重启保存，也可恢复关闭。',
    fixtures: [],
    serviceMode: 'real',
    runMode: 'single',
    execute: async (runtime) => {
      // 只验证偏好，WPS 实际定位、未安装时的提示与回退需在相应环境验证。
      const toggle = () => runtime.page.getByTestId('settings-office-diff-wps')
      const saved = () => runtime.page.evaluate(async () =>
        (await window.api.appSettingsGet()).openOfficeDiffInWps
      )
      await navigateToSettingsSection(runtime.page, 'general')
      expect(await toggle().isChecked()).toBe(false)
      await toggle().click()
      await expect.poll(saved).toBe(true)
      await runtime.restartApp()
      await navigateToSettingsSection(runtime.page, 'general')
      const restored = await toggle().isChecked()
      await toggle().click()
      await expect.poll(saved).toBe(false)
      return { restored, disabled: !(await toggle().isChecked()) }
    },
    assert: async (result, runtime) => {
      await runtime.assertThat(result.restored && result.disabled, {
        name: 'wps-diff-preference-persisted',
        message: '重启保留已开启的差异打开偏好，关闭后界面与保存状态一致。',
        data: result
      })
    }
  })
}, SETTINGS_E2E_TIMEOUT_MS)
