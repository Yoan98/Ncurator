import { it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { navigateToSettingsSection, SETTINGS_E2E_TIMEOUT_MS } from '../../../../harness/e2e/settings'

it(
  'remote-signed-out',
  async () => {
    await runE2ECase({
      caseId: 'remote-signed-out',
      domain: 'settings',
      suite: 'remote',
      requirement: 'SET-REMOTE-001',
      description: 'Signed-out users see help and sign-in before they can enable remote control.',
      fixtures: [],
      serviceMode: 'real',
      runMode: 'single',
      execute: async ({ page }) => {
        await navigateToSettingsSection(page, 'general')
        await page.locator('a[href="#/settings/remote"]').click()
        const login = page.getByRole('button', { name: /^(登录CubeBun|Sign in to CubeBun)$/ })
        await login.waitFor()
        return {
          login: await login.isVisible(),
          help: await page.locator('a[href$="#remote-control"]').isVisible(),
          switches: await page.getByRole('switch').count()
        }
      },
      assert: async (result, runtime) => {
        await runtime.assertThat(result.login && result.help && result.switches === 0, {
          name: 'remote-sign-in-required',
          message: 'Remote settings show sign-in and help without an enable switch.',
          data: result
        })
      }
    })
  },
  SETTINGS_E2E_TIMEOUT_MS
)
