import { describe, expect, it } from 'vitest'
import { importSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_WEB_E2E_TIMEOUT_MS,
  createFixtureWorkspace,
  navigateToSettingsSection,
  seedWebSources,
  waitForWebIndexJobIdle,
  startLocalSettingsHttpServer
} from '../../../../harness/e2e/settings'

describe('settings workspace web e2e', () => {
  it(
    'web-prepare-progress-restore',
    async () => {
      await runE2ECase({
        acceptance: [
          'SET-WEB-003-AC3',
          'SET-WEB-004-AC5',
          'SET-WEB-004-AC10',
          // 成功时对话框自动收起，已失效的停止操作不能回退已完成的网页。
          'SET-WEB-004-AC14'
        ],
        caseId: 'web-prepare-progress-restore',
        domain: 'settings',
        suite: 'workspace',
        groups: ['web'],
        description: '网页索引执行中离开并返回工作空间页后，应恢复分阶段持久化进度。',
        fixtures: [],
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          let workspaceId = ''
          let restoredProgressVisible = false
          let restoredButtonsDisabled = false
          let restoredPrepareButtonName = ''
          let restoredActiveJob = false
          let restoredStepText = ''
          let restoredScanProgressVisible = false
          let restoredScanButtonsDisabled = false
          const httpServer = await startLocalSettingsHttpServer({
            '/web-restore': {
              body: '<html><head><title>Web Restore</title></head><body>Delayed local web fixture.</body></html>',
              delayMs: 5_000
            }
          })

          runtime.registerResource({
            name: 'settings-http-server',
            phase: 'before-app-close',
            dispose: httpServer.close
          })

          await runtime.step({
            name: 'seed-delayed-web-sources',
            message: '创建延迟响应的本地真实网页并进入工作区网页 tab。',
            run: async () => {
              const workspace = await createFixtureWorkspace(page, {
                rootPath: '/tmp/ncurator-e2e-settings-web-prepare-delay-restore',
                name: '网页进度恢复工作区'
              })
              workspaceId = workspace.workspace!.id
              await seedWebSources(page, workspaceId, [httpServer.url('/web-restore')])
              await navigateToSettingsSection(page, 'workspace')
              await page.getByRole('tab', { name: /网页/u }).click()
              await page.getByRole('button', { name: '检查更新', exact: true }).click()
              await page.getByTestId(importSelectors.webSourceIndexJobProgress).waitFor({
                state: 'visible'
              })
              await navigateToSettingsSection(page, 'model')
              await navigateToSettingsSection(page, 'workspace')
              await page.getByRole('tab', { name: /网页/u }).click()
              await page.getByTestId(importSelectors.webSourceIndexJobProgress).waitFor({
                state: 'visible'
              })
              restoredScanProgressVisible = await page
                .getByTestId(importSelectors.webSourceIndexJobProgress)
                .isVisible()
              restoredScanButtonsDisabled =
                (await page.getByRole('button', { name: '检查更新', exact: true }).isDisabled()) ||
                (await page.getByRole('button', { name: '更新索引', exact: true }).isDisabled())
              await page.getByTestId(importSelectors.webSourceIndexJobProgress).waitFor({
                state: 'hidden',
                timeout: SETTINGS_WEB_E2E_TIMEOUT_MS
              })
              await page.getByRole('button', { name: '更新索引', exact: true }).click()
              await page.getByTestId(importSelectors.webSourceIndexJobProgress).waitFor({
                state: 'visible'
              })
              await page
                .getByTestId(importSelectors.webSourceIndexJobProgress)
                .getByText('抓取网页', { exact: true })
                .waitFor({ state: 'visible' })
            }
          })

          await runtime.step({
            name: 'restore-web-progress-after-route-change',
            message: '切到其他设置页再返回网页 tab，确认 active job 进度仍可恢复。',
            run: async () => {
              await navigateToSettingsSection(page, 'model')
              await navigateToSettingsSection(page, 'workspace')
              await page.getByRole('tab', { name: /网页/u }).click()
              await page.getByTestId(importSelectors.webSourceIndexJobProgress).waitFor({
                state: 'visible'
              })
              const activeJobResponse = await page.evaluate(async (selectedWorkspaceId) => {
                return await window.api.workspaceIndexJobGet({
                  workspaceId: String(selectedWorkspaceId || ''),
                  sourceKind: 'web'
                })
              }, workspaceId)
              restoredStepText =
                (await page.getByTestId(importSelectors.webSourceIndexJobProgress).innerText()) ||
                ''
              restoredProgressVisible = await page
                .getByTestId(importSelectors.webSourceIndexJobProgress)
                .isVisible()
              restoredButtonsDisabled =
                (await page.getByRole('button', { name: '检查更新', exact: true }).isDisabled()) ||
                (await page.getByRole('button', { name: '取消', exact: true }).isDisabled())
              restoredPrepareButtonName =
                (await page.getByRole('button', { name: '取消', exact: true }).innerText()) || ''
              restoredActiveJob =
                activeJobResponse.success && activeJobResponse.job?.status === 'running'
            }
          })

          await page.getByRole('button', { name: '取消', exact: true }).click()
          const stop = page.getByTestId(importSelectors.webSourceIndexCancelConfirmButton)
          await stop.waitFor()
          const running = await page.evaluate(
            async () =>
              (await window.api.workspaceIndexJobGet({ workspaceId: '', sourceKind: 'web' })).job
          )
          expect(running).toMatchObject({ status: 'running', action: 'prepare' })
          await waitForWebIndexJobIdle(page, '')
          await stop.waitFor({ state: 'hidden' })
          await page.getByRole('button', { name: '更新索引', exact: true }).waitFor()
          const sources = await page.evaluate(() => window.api.webSourceList({}))
          expect(sources.items.map((item) => item.index_status)).toEqual(['indexed'])
          expect(sources.summary.failed_count).toBe(0)

          return {
            restoredProgressVisible,
            restoredButtonsDisabled,
            restoredPrepareButtonName,
            restoredActiveJob,
            restoredStepText,
            restoredScanProgressVisible,
            restoredScanButtonsDisabled
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.restoredScanProgressVisible && !result.restoredScanButtonsDisabled,
            {
              name: 'web-scan-progress-restores-after-return',
              message:
                '网页检查更新执行中离开并返回网页 tab 后，应恢复进度且两个按钮保持可用，对齐 SET-WEB-003-AC3。',
              data: result
            }
          )
          await runtime.assertThat(
            result.restoredProgressVisible &&
              !result.restoredButtonsDisabled &&
              result.restoredPrepareButtonName.includes('取消') &&
              result.restoredActiveJob &&
              /步骤 [12]\/2/.test(result.restoredStepText),
            {
              name: 'web-progress-restores-after-return',
              message:
                '离开并返回网页 tab 后，应通过持久化 running job 恢复分阶段进度，「检查更新」可用，「更新索引」文案为「取消」且可点，对齐 SET-WEB-004-AC5、SET-WEB-004-AC10。',
              data: result
            }
          )
        }
      })
    },
    SETTINGS_WEB_E2E_TIMEOUT_MS
  )
})
