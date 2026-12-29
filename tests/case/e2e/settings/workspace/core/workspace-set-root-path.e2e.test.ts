import { mkdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { importSelectors } from '../../../../../../src/renderer/src/testing/selectors'
import { queueE2ENativeDialogSelection } from '../../../../../harness/e2e/electronApp'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS,
  addWorkspaceDirectoryThroughNativeDialog,
  getSettingsLocator,
  getSettingsPrefixLocator,
  navigateToSettingsSection,
  removeWorkspaceDirectoryThroughSettingsUi,
  waitForFileIndexJobIdle
} from '../../../../../harness/e2e/settings'

import { copySettingsWorkspace } from '../files/realWorkspaceHelpers'

const normalizeVisibleText = (value: string): string => value.replace(/\s+/g, '')

describe('settings workspace e2e', () => {
  it(
    'workspace-set-root-path',
    async () => {
      await runE2ECase({
        // UI 和工作地址列表移除，工作台候选过滤另验。
        requirement: 'SET-WORKSPACE-006',
        caseId: 'workspace-set-root-path',
        domain: 'settings',
        suite: 'workspace',
        groups: ['core'],
        description: '添加和移除目录，校验重复、已包含及父路径替换，核对扫描结果。',
        fixtures: ['tests/fixtures/settings/workspace-set-root-path'],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const fixtureRoot = await copySettingsWorkspace('workspace-set-root-path')
          const parentRoot = path.join(fixtureRoot, 'parent')
          const childRoot = path.join(parentRoot, 'docs')
          const grandParent = path.join(fixtureRoot, 'grand')
          const nestedUnderGrand = path.join(grandParent, 'inner')
          // An empty directory is part of the initial tree; do not add a scanned placeholder file.
          await mkdir(nestedUnderGrand, { recursive: true })

          await navigateToSettingsSection(page, 'workspace')
          await getSettingsLocator(page, importSelectors.workspaceEmptyState).waitFor({
            state: 'visible'
          })

          const rootId = await runtime.step({
            name: 'add-root-path',
            message: '通过添加目录按钮加入真实父目录。',
            run: async () => {
              const workspaceId = await addWorkspaceDirectoryThroughNativeDialog(page, parentRoot)
              await waitForFileIndexJobIdle(page, workspaceId)
              return workspaceId
            }
          })

          await runtime.step({
            name: 'expand-tree',
            message: '确认目录树可展开看到子文件。',
            run: async () => {
              const tree = getSettingsLocator(page, importSelectors.workspaceTree)
              const root = getSettingsLocator(
                page,
                `${importSelectors.workspaceCardPrefix}-${rootId}`
              )
                .locator('button[aria-expanded]')
                .first()
              if ((await root.getAttribute('aria-expanded')) === 'false') await root.click()
              const docsNode = tree.getByText('docs').first()
              await docsNode.waitFor({ state: 'visible' })
              await docsNode.click()
              await tree.getByText('brief.txt').waitFor({ state: 'visible' })
            }
          })

          const treeText =
            (await getSettingsLocator(page, importSelectors.workspaceTree).textContent()) || ''
          const displayedRootPath = await realpath(parentRoot)
          const rootPathAliases = [parentRoot, displayedRootPath].map(normalizeVisibleText)
          const normalizedTreeText = normalizeVisibleText(treeText)

          for (const [path, reason, ok] of [
            [parentRoot, '目录已添加', importSelectors.workspaceRootConflictExistsOk],
            [childRoot, '目录已包含', importSelectors.workspaceRootConflictNestedOk]
          ] as const) {
            await queueE2ENativeDialogSelection(page, { kind: 'directory', path })
            await getSettingsLocator(page, importSelectors.createWorkspaceButton).click()
            const title = page.locator('.ant-modal-confirm-title', { hasText: reason })
            await title.waitFor({ state: 'visible', timeout: 10_000 })
            await getSettingsLocator(page, ok).click()
            await title.waitFor({ state: 'hidden' })
            const list = await page.evaluate(async () => await window.api.workspaceList())
            await runtime.assertThat(list.items.length === 1 && list.items[0]?.id === rootId, {
              name: path === parentRoot ? 'reject-duplicate' : 'reject-nested-child',
              message: reason + '时拒绝添加并保留现有地址。'
            })
          }

          await runtime.step({
            name: 'remove-workspace',
            message: '移除唯一地址后，文件树和地址列表均为空。',
            run: async () => {
              await removeWorkspaceDirectoryThroughSettingsUi(page, parentRoot)
              await getSettingsLocator(page, importSelectors.workspaceEmptyState).waitFor()
              const list = await page.evaluate(async () => await window.api.workspaceList())
              await runtime.assertThat(
                (await page.getByText('还没有文件地址').isVisible()) &&
                  (await getSettingsPrefixLocator(page, importSelectors.workspaceCardPrefix).count()) === 0 &&
                  list.items.length === 0,
                {
                  name: 'removed-workspace-disappears-from-list',
                  message: '移除地址后显示空态，界面和地址列表均无残留。'
                }
              )
            }
          })

          const parentReplace = await runtime.step({
            name: 'parent-replaces-child',
            message: '先加子目录再加父目录，父目录应自动替换子根。',
            run: async () => {
              const nestedId = await addWorkspaceDirectoryThroughNativeDialog(
                page,
                nestedUnderGrand
              )
              await waitForFileIndexJobIdle(page, nestedId)
              const card = getSettingsLocator(
                page,
                `${importSelectors.workspaceCardPrefix}-${nestedId}`
              )
              const button = card.locator('button[aria-expanded]').first()
              if ((await button.getAttribute('aria-expanded')) === 'false') await button.click()
              await card.getByText('目录中暂无文件', { exact: true }).waitFor({ timeout: 8_000 })
              const workspaceId = await addWorkspaceDirectoryThroughNativeDialog(page, grandParent)
              await waitForFileIndexJobIdle(page, workspaceId)
              const list = await page.evaluate(async () => await window.api.workspaceList())
              return {
                workspaceCount: list.items.length,
                roots: list.items.map((item) => item.root_path),
                grandParentReal: await realpath(grandParent)
              }
            }
          })

          return {
            treeText,
            rootPathVisible: rootPathAliases.some((alias) => normalizedTreeText.includes(alias)),
            treeHasFixtureFile: treeText.includes('brief.txt'),
            parentReplace
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(result.rootPathVisible && result.treeHasFixtureFile, {
            name: 'added-root-path-shows-tree',
            message:
              '添加文件地址后，树顶层应展示该路径，并能展开看到子文件。',
            data: {
              treeText: result.treeText,
              rootPathVisible: result.rootPathVisible,
              treeHasFixtureFile: result.treeHasFixtureFile
            }
          })
          await runtime.assertThat(
            result.parentReplace.workspaceCount === 1 &&
              result.parentReplace.roots.some(
                (root) =>
                  normalizeVisibleText(root) ===
                  normalizeVisibleText(result.parentReplace.grandParentReal)
              ),
            {
              name: 'parent-auto-replaces-child',
              message: '添加父目录应自动替换已添加子根。',
              data: result.parentReplace
            }
          )
        }
      })
    },
    SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS
  )
})
