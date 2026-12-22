import { describe, it } from 'vitest'
import { importSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS,
  createRealWorkspaceWithRoot,
  getSettingsLocator,
  navigateToSettingsSection,
  waitForFileIndexJobIdle
} from '../../../../harness/e2e/settings'
import { copySettingsWorkspace, toSupportedFileStatuses } from './realWorkspaceHelpers'

const LEGACY_DOC_NAME = '长江干线（江苏段）大型船舶通航安全风险分级管控办法（初稿）.doc'

describe('settings workspace e2e', () => {
  it(
    'workspace-prepare-refresh',
    async () => {
      await runE2ECase({
        acceptance: [
          'SET-WORKSPACE-004-AC3',
          'SET-WORKSPACE-004-AC12',
          'SET-WORKSPACE-004-AC7',
          'SET-WORKSPACE-004-AC1',
          'SET-WORKSPACE-004-AC2',
        ],
        caseId: 'workspace-prepare-refresh',
        domain: 'settings',
        suite: 'workspace',
        groups: ['files'],
        description: '点击更新索引后，页面按增量策略执行，并在完成后刷新文件索引状态。',
        fixtures: ['tests/fixtures/workspace'],
        serviceMode: 'real',
        knowledge: 'cached',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const workspaceRoot = await copySettingsWorkspace('workspace-prepare-refresh')
          const workspace = await createRealWorkspaceWithRoot(page, {
            name: '索引工作区',
            rootPath: workspaceRoot
          })
          const workspaceId = workspace.workspace!.id
          let prepareProgressVisible = false
          let prepareProgressText = ''
          let prepareButtonName = ''
          let buttonsDisabled = false
          let directoryCallBaseline = 0
          let directoryCallsWhileRunning = -1
          let directoryCallsAfterCompletion = -1

          await runtime.step({
            name: 'prepare-workspace-through-ui',
            message: '通过 UI 点击更新索引，并确认执行中进度块和按钮状态。',
            run: async () => {
              await navigateToSettingsSection(page, 'workspace')
              await getSettingsLocator(page, importSelectors.workspaceQuickPrepareButton).waitFor({
                state: 'visible'
              })
              await getSettingsLocator(page, importSelectors.workspaceTree).waitFor({
                state: 'visible'
              })
              directoryCallBaseline = await page.evaluate(
                () =>
                  (
                    window as typeof window & {
                      __NCURATOR_E2E_OBSERVER__?: { ipcInvokeEntries: Array<{ name: string }> }
                    }
                  ).__NCURATOR_E2E_OBSERVER__?.ipcInvokeEntries.filter(
                    (entry) => entry.name === 'workspaceDirectoryList'
                  ).length || 0
              )
              await getSettingsLocator(page, importSelectors.workspaceQuickPrepareButton).click()
              await getSettingsLocator(page, importSelectors.workspaceIndexJobProgress).waitFor({
                state: 'visible'
              })
              prepareProgressVisible = true
              await page.waitForFunction(
                (testId) => {
                  const el = document.querySelector(`[data-testid="${testId}"]`)
                  return (
                    el instanceof HTMLElement &&
                    el.querySelector('.ant-progress') !== null &&
                    /(?:正在处理|已处理)\s+\d+\/\d+/.test(el.innerText || '')
                  )
                },
                importSelectors.workspaceIndexJobProgress,
                { timeout: SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS }
              )
              prepareProgressText = (
                (await getSettingsLocator(
                  page,
                  importSelectors.workspaceIndexJobProgress
                ).innerText()) || ''
              ).trim()
              prepareButtonName = (
                (await getSettingsLocator(
                  page,
                  importSelectors.workspaceQuickPrepareButton
                ).innerText()) || ''
              ).trim()
              buttonsDisabled =
                (await getSettingsLocator(
                  page,
                  importSelectors.workspaceQuickScanButton
                ).isDisabled()) &&
                (await getSettingsLocator(
                  page,
                  importSelectors.workspaceQuickPrepareButton
                ).isDisabled())
              directoryCallsWhileRunning = await page.evaluate(
                () =>
                  (
                    window as typeof window & {
                      __NCURATOR_E2E_OBSERVER__?: { ipcInvokeEntries: Array<{ name: string }> }
                    }
                  ).__NCURATOR_E2E_OBSERVER__?.ipcInvokeEntries.filter(
                    (entry) => entry.name === 'workspaceDirectoryList'
                  ).length || 0
              )
              directoryCallsWhileRunning -= directoryCallBaseline
            }
          })

          const result = await waitForFileIndexJobIdle(
            page,
            workspaceId,
            SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS
          )
          directoryCallsAfterCompletion = await page.evaluate(
            () =>
              (
                window as typeof window & {
                  __NCURATOR_E2E_OBSERVER__?: { ipcInvokeEntries: Array<{ name: string }> }
                }
              ).__NCURATOR_E2E_OBSERVER__?.ipcInvokeEntries.filter(
                (entry) => entry.name === 'workspaceDirectoryList'
              ).length || 0
          )
          directoryCallsAfterCompletion -= directoryCallBaseline
          const supportedStatuses = toSupportedFileStatuses(result.tree)

          return {
            prepareProgressVisible,
            prepareProgressText,
            prepareButtonName,
            buttonsDisabled,
            directoryCallsWhileRunning,
            directoryCallsAfterCompletion,
            summary: result.tree.summary,
            supportedStatuses
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.prepareProgressVisible &&
              !result.buttonsDisabled &&
              result.prepareButtonName.includes('取消') &&
              /(?:正在处理|已处理)\s+\d+\/\d+/.test(result.prepareProgressText) &&
              !/\d+%\s*·\s*\d+\/\d+/.test(result.prepareProgressText),
            {
              name: 'prepare-progress-is-visible',
              message:
                '更新索引执行中，界面应展示进度条和下方当前处理项文案，右上角不再重复展示百分比与已处理/总数；「检查更新」可用，「更新索引」文案变为「取消」且可点，对齐 SET-WORKSPACE-004-AC3、SET-WORKSPACE-004-AC12。',
              data: result
            }
          )

          await runtime.assertThat(
            result.directoryCallsWhileRunning === 0 && result.directoryCallsAfterCompletion === 1,
            {
              name: 'prepare-refreshes-directory-once-at-terminal-state',
              message:
                '更新索引执行期间不应反复读取目录，任务结束后当前目录树只应刷新一次，避免 loading 与空态闪烁，对齐 SET-WORKSPACE-004-AC7。',
              data: result
            }
          )

          await runtime.assertThat(
            result.supportedStatuses.length >= 12 &&
              result.summary.needs_index_count === 0 &&
              result.summary.indexed_file_count + result.summary.failed_file_count ===
                result.supportedStatuses.length &&
              result.supportedStatuses.every(
                (item) => item.status === 'indexed' || item.status === 'failed'
              ),
            {
              name: 'prepare-refreshes-index-summary',
              message:
                '真实共享 workspace fixture 中的支持文件应全部完成索引或失败收敛，文件索引摘要和节点状态应同步刷新，对齐 SET-WORKSPACE-004-AC1、SET-WORKSPACE-004-AC2。',
              data: result
            }
          )

          const legacyDocStatus = result.supportedStatuses.find(
            (item) => item.name === LEGACY_DOC_NAME
          )
          await runtime.assertThat(
            legacyDocStatus?.status === 'indexed' && !legacyDocStatus.lastError,
            {
              name: 'prepare-indexes-legacy-doc-fixture',
              message: '真实共享 workspace fixture 中的旧版 .doc 文件应完成索引且没有解析错误。',
              data: legacyDocStatus || null
            }
          )
        }
      })
    },
    SETTINGS_REAL_WORKSPACE_LONG_E2E_TIMEOUT_MS
  )
})
