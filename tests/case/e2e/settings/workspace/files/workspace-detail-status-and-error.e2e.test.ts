import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { importSelectors } from '../../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS,
  createRealWorkspaceWithRoot,
  getSettingsLocator,
  getWorkspaceIndexCounts,
  navigateToSettingsSection
} from '../../../../../harness/e2e/settings'
import { copySettingsWorkspace, runFileIndex, toSupportedFileStatuses } from './realWorkspaceHelpers'

describe('settings workspace e2e', () => {
  it(
    'workspace-detail-status-and-error',
    async () => {
      await runE2ECase({
        // 检查真实解析错误的日志大小、路径和正文。超限截断和其他敏感字段另验。
        requirement: 'SET-WORKSPACE-004',
        caseId: 'workspace-detail-status-and-error',
        domain: 'settings',
        suite: 'workspace',
        groups: ['files'],
        description: '损坏文件显示失败原因，核对索引摘要、错误日志和再次更新时的重试范围。',
        fixtures: ['tests/fixtures/settings/workspace-detail-status-and-error'],
        knowledge: 'cached',
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const workspaceRoot = await copySettingsWorkspace('workspace-detail-status-and-error')
          const inputText = await readFile(path.join(workspaceRoot, 'docs', 'broken.docx'), 'utf8')
          const logPath = path.join(runtime.userDataDir, 'logs', 'app.log')
          const workspace = await createRealWorkspaceWithRoot(page, {
            name: '失败工作区',
            rootPath: workspaceRoot
          })
          const workspaceId = workspace.workspace!.id

          await navigateToSettingsSection(page, 'workspace')
          await getSettingsLocator(page, importSelectors.workspaceQuickPrepareButton).waitFor({
            state: 'visible'
          })
          const runIndex = () => runFileIndex(page, workspaceId, 'prepare')
          const result = await runtime.step({
            name: 'trigger-real-prepare-error',
            message: '点击更新索引，触发损坏 DOCX 文件的真实解析失败。',
            run: runIndex
          })
          await page.getByTestId(importSelectors.workspaceFailedIndexCount).filter({ hasText: /^1$/u }).waitFor()

          const counts = await getWorkspaceIndexCounts(page)
          const treeText =
            (await getSettingsLocator(page, importSelectors.workspaceTree).textContent()) || ''
          const failedItems = toSupportedFileStatuses(result.tree).filter(
            (item) => item.status === 'failed'
          )

          const log = await readFile(logPath, 'utf8')
          const logBytes = Buffer.byteLength(log)
          await runtime.assertThat(
            log.includes('module=workspace-index phase=file-index') &&
              log.includes('broken.docx') &&
              logBytes <= 2 * 1024 * 1024 &&
              !log.includes(workspaceRoot) &&
              !log.includes(inputText.trim()),
            {
              name: 'index-failure-diagnostic-log',
              message:
                '索引失败后记录模块和文件名，日志不含测试资料原文或工作区绝对路径，大小在限制内。',
              data: { logBytes }
            }
          )
          const retry = await runtime.step({
            name: 'retry-failed-index',
            message: '重复更新应产生独立任务并重新处理上次失败的文件。',
            run: runIndex
          })
          const retried = toSupportedFileStatuses(retry.tree)
          await runtime.assertThat(
            result.job.id !== retry.job.id &&
              [result.job, retry.job].every(
                job => job.status === 'failed' && job.total === 1 && job.processed === 1 && job.failed === 1
              ) &&
              retried.length === 1 && retried[0]?.relativePath === 'docs/broken.docx' &&
              retried[0].status === 'failed' && Boolean(retried[0].lastError),
            {
              name: 'failed-file-is-retried',
              message: '两次任务均只处理同一个损坏文件并各记录一次失败。',
              data: { first: result.job, retry: retry.job }
            }
          )
          return {
            summary: { ...result.tree.summary },
            counts,
            treeText,
            failedItems
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.summary.needs_index_count === 0 &&
              result.summary.failed_file_count === 1 &&
              result.counts.pending === 0 &&
              result.counts.failed === 1,
            {
              name: 'workspace-summary-separates-pending-and-failed',
              message:
                '文件 tab 应分别显示待索引 0 个、失败待重试 1 个。',
              data: result
            }
          )

          await runtime.assertThat(
            result.failedItems.length === 1 &&
              result.failedItems[0]?.name === 'broken.docx' &&
              result.failedItems[0]?.lastError.length > 0 &&
              result.failedItems[0]?.relativePath === 'docs/broken.docx' &&
              !result.treeText.includes('docs/broken.docx'),
            {
              name: 'file-level-failure-state-is-preserved',
              message:
                '文件索引失败后，失败状态和错误信息保留在文件级记录中；目录树不展示文件相对路径副标题。',
              data: result
            }
          )
        }
      })
    },
    SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS
  )
})
