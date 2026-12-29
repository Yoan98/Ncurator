import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS,
  createRealWorkspaceWithRoot,
  navigateToSettingsSection
} from '../../../../../harness/e2e/settings'
import { copySettingsWorkspace, runFileIndex, toSupportedFileStatuses } from './realWorkspaceHelpers'

describe('settings workspace e2e', () => {
  it(
    'workspace-prepare-file-failure-isolated',
    async () => {
      await runE2ECase({
        requirement: 'SET-WORKSPACE-004',
        caseId: 'workspace-prepare-file-failure-isolated',
        domain: 'settings',
        suite: 'workspace',
        groups: ['files'],
        description:
          '单个文件索引失败不应导致 Settings 页面或 Electron 应用退出，并应留下文件级失败状态。',
        fixtures: ['tests/fixtures/settings/workspace-prepare-file-failure-isolated'],
        knowledge: 'cached',
        serviceMode: 'real',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const workspaceRoot = await copySettingsWorkspace(
            'workspace-prepare-file-failure-isolated'
          )
          const workspace = await createRealWorkspaceWithRoot(page, {
            name: '失败隔离工作区',
            rootPath: workspaceRoot
          })
          const workspaceId = workspace.workspace!.id

          await navigateToSettingsSection(page, 'workspace')
          const result = await runFileIndex(page, workspaceId, 'prepare')
          const pingTree = await page.evaluate(async (selectedWorkspaceId) => {
            return await window.api.workspaceTree({
              workspaceId: selectedWorkspaceId,
              includeUnsupported: true
            })
          }, workspaceId)

          return {
            finalSummary: { ...result.tree.summary },
            statuses: toSupportedFileStatuses(result.tree),
            pingTotal: pingTree.total
          }
        },
        assert: async (result, runtime) => {
          const broken = result.statuses.find((item) => item.relativePath === 'broken.docx')
          const valid = result.statuses.find((item) => item.relativePath === 'ok/sample-edit.docx')

          await runtime.assertThat(Boolean(result.pingTotal >= 2), {
            name: 'app-remains-responsive-after-file-failure',
            message:
              '单文件失败后，Settings 页面仍应能通过 IPC 读取目录树，不能导致应用退出。',
            data: result
          })

          await runtime.assertThat(
            broken?.status === 'failed' &&
              Boolean(broken.lastError) &&
              valid?.status === 'indexed',
            {
              name: 'file-failure-is-file-level',
              message:
                '损坏文件应保留文件级 failed/last_error，其他支持文件也应完成自身状态收敛。',
              data: result
            }
          )
        }
      })
    },
    SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS
  )
})
