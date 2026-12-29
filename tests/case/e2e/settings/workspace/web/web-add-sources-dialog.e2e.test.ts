import { describe, it } from 'vitest'
import { importSelectors } from '../../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_WEB_E2E_TIMEOUT_MS,
  getSettingsLocator,
  getSettingsPrefixLocator,
  navigateToSettingsSection
} from '../../../../../harness/e2e/settings'

describe('settings workspace web e2e', () => {
  it(
    'web-add-sources-dialog',
    async () => {
      await runE2ECase({
        // 这里只验证未抓取的卡片。已抓取网页的标题与时间在更新索引后另验。
        requirement: 'SET-WEB-002',
        caseId: 'web-add-sources-dialog',
        domain: 'settings',
        suite: 'workspace',
        groups: ['web'],
        description: '多行添加网页、校验空输入、核对列表与逐项删除。',
        fixtures: [],
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const urls = ['https://example.com/one', 'https://example.com/two']
          const cards = getSettingsPrefixLocator(page, importSelectors.webSourceCardPrefix)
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
            message: '进入全局网页列表并打开添加弹窗。',
            run: async () => {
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
              await page.getByRole('dialog').getByText('请至少输入一个 URL').waitFor()
              emptyWarningShown = true
            }
          })

          const noticeShown = await runtime.step({
            name: 'submit-multi-line-urls',
            message: '输入两条不同 URL 和一条重复 URL 并提交，确认弹窗关闭且列表刷新。',
            run: async () => {
              await urlTextarea.fill([...urls, urls[0]].join('\n'))
              // 在提交前逐帧等待短暂的成功提示，列表和删除仍单独核对。
              const notice = page.waitForFunction(
                () => document.body.innerText.includes('网页已添加，等待索引'),
                undefined,
                { polling: 'raf', timeout: 5_000 }
              ).then(
                () => true,
                (error: unknown) => {
                  if (error instanceof Error && error.name === 'TimeoutError') return false
                  throw error
                }
              )
              await getSettingsLocator(page, importSelectors.webSourceConfirmButton).click()
              await getSettingsLocator(page, importSelectors.webSourceModal).waitFor({
                state: 'hidden'
              })
              modalClosedAfterSubmit = true
              await page.waitForFunction(
                (selector) => document.querySelectorAll(selector).length === 2,
                `[data-testid^="${importSelectors.webSourceCardPrefix}-"]`
              )
              return await notice
            }
          })

          const cardCount = await cards.count()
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

          const reopenedTextareaValue = await urlTextarea.inputValue()
          await getSettingsLocator(page, importSelectors.webSourceCancelButton).click()
          await urlTextarea.waitFor({ state: 'hidden' })
          await runtime.step({
            name: 'check-and-delete-web-sources',
            message: '核对尚未抓取的网页卡片，删除一条不影响另一条，全部删除后显示空态。',
            run: async () => {
              for (const [index, url] of urls.entries()) {
                const card = cards.filter({ hasText: url })
                const text = await card.innerText()
                await runtime.assertThat(
                  (await cards.count()) === urls.length - index &&
                    text.includes(url) && text.includes('可索引') &&
                    /最近更新时间:\s*无/u.test(text) && /删\s*除/u.test(text),
                  {
                    name: 'web-card-' + index,
                    message: '未抓取网页显示地址、可索引状态、空更新时间和删除入口。'
                  }
                )
                await card.locator(`[data-testid^="${importSelectors.webSourceDeleteButtonPrefix}-"]`).click()
                await getSettingsLocator(page, importSelectors.webSourceDeleteConfirmButton).click()
                await card.waitFor({ state: 'hidden' })
              }
              await page.getByText('暂无网页').waitFor()
              await runtime.assertThat((await cards.count()) === 0, {
                name: 'delete-removes-web-source-from-list',
                message: '删除全部网页后，列表显示空态且没有残留卡片。'
              })
            }
          })

          return {
            noticeShown,
            emptyListDisabled,
            scanEnabled,
            pending,
            emptyWarningShown,
            modalClosedAfterSubmit,
            maskClickPreservedInput,
            webManagementEmbedded,
            workspaceRoutePreserved,
            cardCount,
            reopenedTextareaValue
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(result.webManagementEmbedded && result.workspaceRoutePreserved, {
            name: 'web-management-stays-in-workspace-detail',
            message:
              '网页资料列表和添加入口应直接位于当前工作空间详情中，并保持在工作空间设置路由。',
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
            message: '输入为空时，提交应被拦截，并提示至少输入一个 URL。',
            data: result
          })

          await runtime.assertThat(result.maskClickPreservedInput, {
            name: 'web-source-dialog-mask-click-keeps-input',
            message:
              '添加网页资料时点击弹窗遮罩不应关闭弹窗或清空已输入 URL。',
            data: result
          })

          await runtime.assertThat(result.cardCount === 2, {
            name: 'multi-line-submit-adds-sources',
            message:
              '多行 URL 提交成功后，应把对应网页资料加入当前工作区列表。',
            data: result
          })

          await runtime.assertThat(
            result.modalClosedAfterSubmit && result.reopenedTextareaValue === '',
            {
              name: 'dialog-closes-and-clears-after-success',
              message:
                '提交成功后，添加弹窗应关闭，再次打开时输入内容应已清空，且当前工作区网页资料列表已刷新。',
              data: result
            }
          )
          await runtime.assertThat(result.noticeShown, {
            name: 'web-source-added-notice',
            message: '提交成功时应显示「网页已添加，等待索引」。',
            data: result
          })
        }
      })
    },
    SETTINGS_WEB_E2E_TIMEOUT_MS
  )
})
