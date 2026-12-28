import { describe, it } from 'vitest'
import { importSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_WEB_E2E_TIMEOUT_MS,
  createFixtureWorkspace,
  getSettingsLocator,
  getSettingsPrefixLocator,
  navigateToSettingsSection
} from '../../../../harness/e2e/settings'

describe('settings workspace web e2e', () => {
  it(
    'web-add-sources-dialog',
    async () => {
      await runE2ECase({
        acceptance: [
          'SET-WORKSPACE-005-AC3',
          'SET-WEB-001-AC3',
          'SET-WEB-002-AC1',
          'SET-WEB-002-AC4',
          'SET-WEB-002-AC2',
          'SET-WEB-002-AC3',
          'SET-WEB-003-AC5',
          // 仅核对空列表的索引入口，清理行为另需已安装的模型。
          'SET-WEB-004-AC9'
        ],
        caseId: 'web-add-sources-dialog',
        domain: 'settings',
        suite: 'workspace',
        groups: ['web'],
        description: '网页资料添加弹窗支持空输入校验、多行 URL 提交和成功后的清空收尾。',
        fixtures: [],
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const urlTextarea = page.getByPlaceholder('每行一个 URL')
          const scan = page.getByRole('button', { name: '检查更新', exact: true })
          const prepare = page.getByRole('button', { name: '更新索引', exact: true })
          let emptyListDisabled = false
          let emptyWarningShown = false
          let modalClosedAfterSubmit = false
          let maskClickPreservedInput = false
          let webManagementEmbedded = false
          let workspaceRoutePreserved = false

          await runtime.step({
            name: 'open-add-dialog',
            message: '创建工作区，进入网页 tab 并打开添加网页弹窗。',
            run: async () => {
              await createFixtureWorkspace(page, {
                rootPath: '/tmp/settings-web-add-dialog-workspace',
                name: '网页资料工作区'
              })
              await navigateToSettingsSection(page, 'workspace')
              await page.getByRole('tab', { name: /网页/u }).click()
              await scan.waitFor({ state: 'visible' })
              emptyListDisabled = (await scan.isDisabled()) && (await prepare.isDisabled())
              webManagementEmbedded =
                (await getSettingsLocator(page, importSelectors.webSourceSection).isVisible()) &&
                (await getSettingsLocator(page, importSelectors.webSourceList).isVisible()) &&
                (await getSettingsLocator(
                  page,
                  importSelectors.webSourceOpenModalButton
                ).isVisible())
              workspaceRoutePreserved =
                (await page.evaluate(() => window.location.hash)) === '#/settings/workspace'
              await getSettingsLocator(page, importSelectors.webSourceOpenModalButton).click()
              await urlTextarea.waitFor({ state: 'visible' })
              await urlTextarea.fill('https://example.com/mask-preserved')
              await page
                .locator('.ant-modal-wrap')
                .last()
                .click({ position: { x: 8, y: 8 } })
              maskClickPreservedInput =
                (await urlTextarea.isVisible()) &&
                (await urlTextarea.inputValue()) === 'https://example.com/mask-preserved'
              await urlTextarea.clear()
            }
          })

          await runtime.step({
            name: 'validate-empty-submit',
            message: '空输入直接提交，确认页面给出至少输入一个 URL 的提示。',
            run: async () => {
              await getSettingsLocator(page, importSelectors.webSourceConfirmButton).click()
              await page.getByText('请至少输入一个 URL').waitFor({ state: 'visible' })
              emptyWarningShown = true
            }
          })

          await runtime.step({
            name: 'submit-multi-line-urls',
            message: '输入两行 URL 并提交，确认弹窗关闭且列表刷新。',
            run: async () => {
              await urlTextarea.fill('https://example.com/one\nhttps://example.com/two')
              await getSettingsLocator(page, importSelectors.webSourceConfirmButton).click()
              await getSettingsLocator(page, importSelectors.webSourceModal).waitFor({
                state: 'hidden'
              })
              modalClosedAfterSubmit = true
              await page.waitForFunction(
                (selector) => document.querySelectorAll(selector).length === 2,
                `[data-testid^="${importSelectors.webSourceCardPrefix}-"]`
              )
            }
          })

          const scanEnabled = await scan.isEnabled()
          const pending = await getSettingsLocator(
            page,
            importSelectors.webSourcePendingIndexCount
          ).innerText()
          await runtime.step({
            name: 'reopen-dialog',
            message: '重新打开弹窗，检查输入内容是否已经清空。',
            run: async () => {
              await getSettingsLocator(page, importSelectors.webSourceOpenModalButton).click()
              await urlTextarea.waitFor({ state: 'visible' })
            }
          })

          return {
            emptyListDisabled,
            scanEnabled,
            pending,
            emptyWarningShown,
            modalClosedAfterSubmit,
            maskClickPreservedInput,
            webManagementEmbedded,
            workspaceRoutePreserved,
            cardCount: await getSettingsPrefixLocator(
              page,
              importSelectors.webSourceCardPrefix
            ).count(),
            reopenedTextareaValue: await urlTextarea.inputValue()
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(result.webManagementEmbedded && result.workspaceRoutePreserved, {
            name: 'web-management-stays-in-workspace-detail',
            message:
              '网页资料列表和添加入口应直接位于当前工作空间详情中，并保持在工作空间设置路由，对齐 SET-WORKSPACE-005-AC3、SET-WEB-001-AC3。',
            data: result
          })

          await runtime.assertThat(
            result.emptyListDisabled && result.scanEnabled && result.pending === '2',
            {
              name: 'web-source-list-action-availability',
              message: '空列表不允许检查或索引，添加两条待索引网页后可以检查更新。',
              data: result
            }
          )

          await runtime.assertThat(result.emptyWarningShown, {
            name: 'empty-submit-is-blocked',
            message: '输入为空时，提交应被拦截，并提示至少输入一个 URL，对齐 SET-WEB-002-AC1。',
            data: result
          })

          await runtime.assertThat(result.maskClickPreservedInput, {
            name: 'web-source-dialog-mask-click-keeps-input',
            message:
              '添加网页资料时点击弹窗遮罩不应关闭弹窗或清空已输入 URL，对齐 SET-WEB-002-AC4。',
            data: result
          })

          await runtime.assertThat(result.cardCount === 2, {
            name: 'multi-line-submit-adds-sources',
            message:
              '多行 URL 提交成功后，应把对应网页资料加入当前工作区列表，对齐 SET-WEB-002-AC2。',
            data: result
          })

          await runtime.assertThat(
            result.modalClosedAfterSubmit && result.reopenedTextareaValue === '',
            {
              name: 'dialog-closes-and-clears-after-success',
              message:
                '提交成功后，添加弹窗应关闭，再次打开时输入内容应已清空，且当前工作区网页资料列表已刷新，对齐 SET-WEB-002-AC3。',
              data: result
            }
          )
        }
      })
    },
    SETTINGS_WEB_E2E_TIMEOUT_MS
  )
})
