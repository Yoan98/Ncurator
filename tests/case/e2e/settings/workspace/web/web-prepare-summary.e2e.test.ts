import { describe, it } from 'vitest'
import type { Page } from 'playwright'
import { importSelectors } from '../../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_WEB_E2E_TIMEOUT_MS,
  createFixtureWorkspace,
  getWebSourceIndexCounts,
  navigateToSettingsSection,
  seedWebSources,
  startLocalSettingsHttpServer,
  waitForWebIndexJobIdle
} from '../../../../../harness/e2e/settings'

const waitForPreparedWebSources = async (page: Page): Promise<void> => {
  const deadline = Date.now() + SETTINGS_WEB_E2E_TIMEOUT_MS
  for (;;) {
    const response = await page.evaluate(async () => {
      return await window.api.webSourceList({})
    })
    const prepared =
      response.summary.failed_count === 1 &&
      response.items.some((item) => item.index_status === 'indexed') &&
      response.items.some((item) => item.index_status === 'crawl_failed')
    if (prepared) return
    if (Date.now() >= deadline) {
      throw new Error('web sources did not reach prepared statuses')
    }
    await page.waitForTimeout(100)
  }
}

describe('settings workspace web e2e', () => {
  it(
    'web-prepare-summary',
    async () => {
      await runE2ECase({
        // 验证页面成功与抓取失败的组合，抓取时间同步和实际索引失败需分别验证。
        // 核对零待索引时清理入口可用，不验证是否再次抓取。
        requirement: 'SET-WEB-004',
        caseId: 'web-prepare-summary',
        domain: 'settings',
        suite: 'workspace',
        groups: ['web'],
        description: '更新网页索引后，会区分已索引与爬取失败结果，并刷新摘要统计。',
        fixtures: [],
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const button = (name: string) => page.getByRole('button', { name, exact: true })
          const actionsEnabled = async (other: string) =>
            (await button('检查更新').isEnabled()) && (await button(other).isEnabled())
          const progressBlock = page.getByTestId(importSelectors.webSourceIndexJobProgress)
          const httpServer = await startLocalSettingsHttpServer({
            '/prepare-success': {
              body: '<html><head><title>Prepare Success</title></head><body>Local web fixture for indexing.</body></html>',
              delayMs: 5_000
            },
            '/refresh-fail': {
              body: '<html><head><title>Refresh First Pass</title></head><body>Available during scan.</body></html>',
              responses: [
                {
                  body: '<html><head><title>Refresh First Pass</title></head><body>Available during scan.</body></html>',
                  delayMs: 5_000
                },
                {
                  status: 500,
                  body: 'refresh failed during prepare',
                  delayMs: 5_000
                }
              ]
            }
          })

          runtime.registerResource({
            name: 'settings-http-server',
            phase: 'before-app-close',
            dispose: httpServer.close
          })

          const scan = await runtime.step({
            name: 'seed-web-sources',
            message: '预置一条本地可成功索引网页和一条本地失败网页，进入网页 tab。',
            run: async () => {
              const workspace = await createFixtureWorkspace(page, {
                rootPath: '/tmp/settings-web-prepare-summary',
                name: '网页索引工作区'
              })
              const workspaceId = workspace.workspace!.id
              await seedWebSources(page, workspaceId, [
                httpServer.url('/prepare-success'),
                httpServer.url('/refresh-fail')
              ])
              await navigateToSettingsSection(page, 'workspace')
              await page.getByRole('tab', { name: /网页/u }).click()
              await button('检查更新').click()
              await progressBlock.waitFor({ state: 'visible' })
              const enabled = await actionsEnabled('更新索引')
              await waitForWebIndexJobIdle(page, workspaceId)
              const scanResult = await page.evaluate(() => window.api.webSourceList({}))
              await page
                .getByTestId(importSelectors.webSourcePendingIndexCount)
                .filter({ hasText: /^2$/u })
                .waitFor({ state: 'visible' })
              const retryRowHidden = !(await page
                .getByTestId(importSelectors.webSourceFailedIndexCount)
                .isVisible())
              return {
                workspaceId,
                enabled,
                retryRowHidden,
                pending: scanResult.summary.needs_index_count,
                statuses: scanResult.items.map((item) => item.index_status)
              }
            }
          })

          const prepare = await runtime.step({
            name: 'prepare-web-sources',
            message: '点击更新索引，确认成功和失败结果都被写回列表状态。',
            run: async () => {
              await button('更新索引').click()
              await progressBlock.waitFor({ state: 'visible' })
              await progressBlock.getByText('抓取网页', { exact: true }).waitFor({
                state: 'visible'
              })
              await page.waitForFunction(
                (testId) => {
                  const el = document.querySelector(`[data-testid="${testId}"]`)
                  return (
                    el instanceof HTMLElement &&
                    el.querySelector('.ant-progress') !== null &&
                    /步骤 [12]\/2 (抓取网页|建立索引)：\d+\/\d+/.test(el.innerText || '')
                  )
                },
                importSelectors.webSourceIndexJobProgress,
                { timeout: SETTINGS_WEB_E2E_TIMEOUT_MS }
              )
              const progressText = await progressBlock.innerText()
              const enabled = await actionsEnabled('取消')
              const prepareButtonName = await button('取消').innerText()
              await waitForPreparedWebSources(page)
              await waitForWebIndexJobIdle(page, scan.workspaceId)
              return { enabled, prepareButtonName, progressText }
            }
          })

          const webList = await page.evaluate(() => window.api.webSourceList({}))
          return {
            scan,
            prepare,
            ready: await actionsEnabled('更新索引'),
            uiSummary: await getWebSourceIndexCounts(page),
            summary: { ...webList.summary },
            statuses: webList.items.map((item) => item.index_status)
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.scan.enabled &&
              result.scan.pending === 2 &&
              result.scan.retryRowHidden &&
              result.scan.statuses.length === 2 &&
              result.scan.statuses.every((status) => status === 'needs_index'),
            {
              name: 'web-scan-refreshes-summary-before-prepare',
              message:
                '检查更新时应展示进度且两个索引按钮保持可用，并把两条网页资料刷新为可索引状态。',
              data: result
            }
          )

          await runtime.assertThat(
            result.prepare.enabled &&
              result.prepare.prepareButtonName.includes('取消') &&
              /步骤 [12]\/2 (抓取网页|建立索引)：\d+\/\d+/.test(result.prepare.progressText) &&
              !/\d+%\s*·\s*\d+\/\d+/.test(result.prepare.progressText),
            {
              name: 'prepare-web-progress-is-visible',
              message:
                '网页索引执行中应展示抓取/索引进度条和下方阶段处理文案，右上角不再重复展示百分比与已处理/总数；「检查更新」可用，「更新索引」文案变为「取消」且可点。',
              data: result
            }
          )

          await runtime.assertThat(
            result.ready &&
              result.uiSummary.pending === 0 &&
              result.uiSummary.failed === 1 &&
              !result.prepare.progressText.includes('已处理'),
            {
              name: 'prepare-summary-and-progress-copy-match-file-view',
              message:
                '网页 tab 应分别显示待索引 0 个、失败待重试 1 个，并且进度块只保留左侧运行文案，不再单独展示“已处理”区域。',
              data: result
            }
          )

          await runtime.assertThat(
            result.statuses.includes('indexed') && result.summary.needs_index_count === 0,
            {
              name: 'prepare-updates-successful-web-sources',
              message:
                '更新索引成功后，已成功处理的网页应转为已索引，并刷新摘要统计。',
              data: result
            }
          )

          await runtime.assertThat(
            result.statuses.includes('crawl_failed') && result.summary.failed_count === 1,
            {
              name: 'prepare-distinguishes-crawl-failures',
              message: '更新索引失败时，应明确区分爬取失败并写回失败数量。',
              data: result
            }
          )
        }
      })
    },
    SETTINGS_WEB_E2E_TIMEOUT_MS
  )
})
