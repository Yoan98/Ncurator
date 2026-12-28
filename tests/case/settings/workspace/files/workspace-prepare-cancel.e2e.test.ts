import { describe, expect, it } from 'vitest'
import { importSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS,
  createRealWorkspaceWithRoot,
  getSettingsLocator,
  navigateToSettingsSection,
  waitForFileIndexJobIdle
} from '../../../../harness/e2e/settings'
import { copySettingsWorkspace } from './realWorkspaceHelpers'

describe('settings workspace e2e', () => {
  it(
    'workspace-prepare-cancel',
    async () => {
      await runE2ECase({
        acceptance: [
          'SET-WORKSPACE-004-AC12',
          'SET-WORKSPACE-004-AC13',
          'SET-WORKSPACE-004-AC3',
          'SET-WORKSPACE-004-AC14',
          'SET-WORKSPACE-004-AC15'
        ],
        caseId: 'workspace-prepare-cancel',
        domain: 'settings',
        suite: 'workspace',
        groups: ['files'],
        description: '更新索引进行中可取消，停止后按钮恢复且仍有未完成文件。',
        fixtures: ['tests/fixtures/settings/workspace-prepare-cancel'],
        knowledge: 'cached',
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          // Both roots have work. Observe the actual start order instead of assuming list order.
          const roots: string[] = []
          for (const name of ['文件取消索引工作区', '排队的文件地址']) {
            const rootPath = await copySettingsWorkspace('workspace-prepare-cancel')
            const added = await createRealWorkspaceWithRoot(page, { name, rootPath })
            const id = added.workspace!.id
            await waitForFileIndexJobIdle(page, id)
            roots.push(id)
          }
          await navigateToSettingsSection(page, 'workspace')
          const observed = await page.evaluateHandle(() => {
            const started = new Set<string>()
            const unsubscribe = window.api.onWorkspaceIndexJobProgress((job) => {
              if (job.source_kind === 'file' && job.action === 'prepare')
                started.add(job.workspace_id)
            })
            return { started, unsubscribe }
          })
          await getSettingsLocator(page, importSelectors.workspaceQuickPrepareButton).click()
          await getSettingsLocator(page, importSelectors.workspaceIndexJobProgress).waitFor({
            state: 'visible'
          })
          await expect.poll(() => observed.evaluate(({ started }) => started.size)).toBe(1)
          const workspaceId = await observed.evaluate(({ started }) => [...started][0])
          const queuedId = roots.find((id) => id !== workspaceId)!
          expect(roots).toContain(workspaceId)
          await page.waitForFunction(
            async (id) => {
              const { job } = await window.api.workspaceIndexJobGet({
                workspaceId: id,
                sourceKind: 'file'
              })
              return (
                job?.status === 'running' &&
                job.total_count > 1 &&
                job.processed_count < job.total_count
              )
            },
            workspaceId,
            { timeout: SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS }
          )
          const prepareButton = getSettingsLocator(
            page,
            importSelectors.workspaceQuickPrepareButton
          )
          const cancelLabel = ((await prepareButton.innerText()) || '').trim()
          const cancelDisabled = await prepareButton.isDisabled()
          await prepareButton.hover()
          await expect.poll(() => page.getByRole('tooltip').count()).toBe(0)
          await prepareButton.click()
          const dialog = page.getByRole('dialog')
          await dialog.waitFor({ state: 'visible' })
          const dialogText = (await dialog.innerText()) || ''
          await getSettingsLocator(page, importSelectors.workspaceIndexCancelContinueButton).click()
          await dialog.waitFor({ state: 'hidden' })
          const continuedProgressVisible = await getSettingsLocator(
            page,
            importSelectors.workspaceIndexJobProgress
          ).isVisible()

          await prepareButton.click()
          await dialog.waitFor({ state: 'visible' })
          await getSettingsLocator(page, importSelectors.workspaceIndexCancelConfirmButton).click()
          const idle = await waitForFileIndexJobIdle(
            page,
            workspaceId,
            SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS
          )
          await expect.poll(() => prepareButton.innerText()).toContain('更新索引')
          const idleButtonName = (await prepareButton.innerText()).trim()
          const queued = await waitForFileIndexJobIdle(page, queuedId)
          const started = await observed.evaluate((state) => {
            state.unsubscribe()
            return [...state.started]
          })
          expect(started).toEqual([workspaceId])
          expect(queued.tree.summary.needs_index_count).toBeGreaterThan(0)
          expect(queued.tree.summary.indexed_file_count).toBe(0)

          return {
            cancelLabel,
            cancelDisabled,
            dialogText,
            continuedProgressVisible,
            idleButtonName,
            summary: { ...idle.tree.summary }
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.cancelLabel.includes('取消') && result.cancelDisabled === false,
            {
              name: 'prepare-button-becomes-cancel',
              message: '更新索引执行中按钮文案应为「取消」且可点，对齐 SET-WORKSPACE-004-AC12。',
              data: result
            }
          )
          await runtime.assertThat(
            result.dialogText.includes('尚未完成的将不会继续索引') &&
              result.dialogText.includes('已经完成的索引会保留') &&
              !/已完成 \d+ 个文件/.test(result.dialogText) &&
              !/剩余 \d+ 个文件将停止/.test(result.dialogText) &&
              result.continuedProgressVisible,
            {
              name: 'cancel-dialog-confirms-stop-and-continue-keeps-running',
              message:
                '取消确认框应说明尚未完成的将不会继续索引，且不展示已完成/剩余数量；继续更新后任务继续跑，对齐 SET-WORKSPACE-004-AC13。',
              data: result
            }
          )
          await runtime.assertThat(
            result.idleButtonName.includes('更新索引') &&
              result.summary.failed_file_count === 0 &&
              result.summary.needs_index_count + result.summary.failed_file_count > 0 &&
              result.summary.failed_file_count < result.summary.file_count,
            {
              name: 'cancel-restores-button-and-leaves-unfinished-files',
              message:
                '停止后按钮回到「更新索引」，仍有可索引或失败文件且未全部变成失败，部分验证 SET-WORKSPACE-004-AC14。',
              data: result
            }
          )
        }
      })
    },
    SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS
  )
})
