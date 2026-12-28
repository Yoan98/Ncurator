import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_RESULT_E2E_TIMEOUT_MS,
  getWorkbenchLocator,
  navigateToWorkbench,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'workbench-help-entry'

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: ['WB-COMPOSER-011-AC1', 'WB-COMPOSER-011-AC2'],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['composer'],
        description: '验证 Workbench 左侧使用帮助入口打开官网联系页且不改变会话路由。',
        fixtures: [],
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const { distribution } = await page.evaluate(() => window.api.appStartupGetStatus())
          const locale = await page.locator('html').getAttribute('lang')
          const origin =
            distribution === 'domestic' ? 'https://www.guanzhangai.cn' : 'https://www.ncurator.com'
          const contactUrl = origin + (locale === 'zh-CN' ? '/zh/contact' : '/en/contact')
          await navigateToWorkbench(page, { waitForSessionListText: false })
          if (distribution === 'domestic') await page.getByTestId('desktop-account-menu').click()
          const helpButton =
            distribution === 'domestic'
              ? page.getByRole('menuitem', { name: /^(帮助|Help)$/u })
              : getWorkbenchLocator(page, workbenchSelectors.settingsHelpButton)
          await helpButton.waitFor({ state: 'visible' })
          const routeBeforeClick = await page.evaluate(() => window.location.hash)
          const accessibleName =
            distribution === 'domestic'
              ? await helpButton.innerText()
              : (await helpButton.getAttribute('aria-label')) || ''
          await helpButton.click()
          const signals = await runtime.collectSignals()

          return {
            contactUrl,
            accessibleName,
            routeBeforeClick,
            routeAfterClick: await page.evaluate(() => window.location.hash),
            openExternalCalls: signals.ipcInvokeEntries.filter(
              (entry) => entry.name === 'openExternal'
            )
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            /帮助|(?:View )?Help/iu.test(result.accessibleName) &&
              result.routeAfterClick === result.routeBeforeClick &&
              result.openExternalCalls.some((entry) => entry.payload === result.contactUrl),
            {
              name: 'workbench-help-entry-opens-official-contact',
              message:
                'Workbench 使用帮助入口应打开当前语言的官网联系页，并保持当前会话路由，对齐 WB-COMPOSER-011。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_RESULT_E2E_TIMEOUT_MS
  )
})
