import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { expect, it } from 'vitest'
import { importSelectors } from '../../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS,
  addWebSourceThroughSettingsUi,
  addWorkspaceDirectoryThroughNativeDialog,
  startLocalSettingsHttpServer,
  waitForFileIndexJobIdle,
  waitForWebIndexJobIdle
} from '../../../../../harness/e2e/settings'
import { copySettingsWorkspace, runFileIndex, toSupportedFileStatuses } from './realWorkspaceHelpers'

it('workspace-index-maintenance', async () => {
  await runE2ECase({
    requirement: 'SET-WORKSPACE-011',
    caseId: 'workspace-index-maintenance',
    domain: 'settings',
    suite: 'workspace',
    groups: ['files'],
    description: '排除子目录后仅索引其余文件，清空全部索引仍保留原资料、地址与排除规则。',
    fixtures: ['tests/fixtures/settings/workspace-prepare-sequential-addresses'],
    knowledge: 'cached',
    serviceMode: 'real',
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const root = await copySettingsWorkspace('workspace-index-maintenance')
      const first = path.join(root, 'first')
      const file = path.join(first, 'alpha.txt')
      const other = path.join(root, 'second', 'beta.txt')
      const contents = () => Promise.all([readFile(file, 'utf8'), readFile(other, 'utf8')])
      const original = await contents()
      const id = await addWorkspaceDirectoryThroughNativeDialog(page, root)
      await waitForFileIndexJobIdle(page, id)
      const build = await runFileIndex(page, id, 'prepare')
      expect(build.tree.summary.indexed_file_count).toBe(2)

      const server = await startLocalSettingsHttpServer({
        '/source': { body: '<html><title>Local source</title><body>Local webpage for index maintenance.</body></html>' }
      })
      runtime.registerResource({ name: 'maintenance-web', phase: 'before-app-close', dispose: server.close })
      const url = server.url('/source')
      const web = async () => (await page.evaluate(() => window.api.webSourceList({}))).items
      await addWebSourceThroughSettingsUi(page, url)
      await page.getByRole('button', { name: '更新索引', exact: true }).click()
      await expect.poll(async () => (await web())[0]?.index_status, { timeout: 45_000 }).toBe('indexed')
      await waitForWebIndexJobIdle(page, '')
      await page.getByRole('tab', { name: /文件/u }).click()

      const exclusions = () => page.evaluate(() => window.api.workspaceExclusions())
      await page.getByRole('button', { name: /索引排除路径.*0/u }).click()
      const dialog = page.getByRole('dialog')
      const manual = dialog.getByPlaceholder('输入工作地址内的完整路径')
      await manual.fill(file)
      await dialog.getByRole('button', { name: '手动添加' }).click()
      const parent = dialog.getByRole('checkbox', { name: root })
      await expect.poll(() => parent.evaluate((input) => input instanceof HTMLInputElement && input.indeterminate)).toBe(true)
      await dialog.getByRole('button', { name: root }).click()
      await dialog.getByRole('checkbox', { name: 'first' }).click()
      await dialog.getByRole('button', { name: /保\s*存/u }).click()
      await dialog.waitFor({ state: 'hidden' })
      await expect.poll(exclusions).toEqual([first])
      const tree = () => page.evaluate((workspaceId) => window.api.workspaceTree({ workspaceId }), id)
      expect((await tree()).summary.indexed_file_count).toBe(1)
      for (const action of ['scan', 'prepare'] as const) {
        const result = await runFileIndex(page, id, action)
        expect(result.job.status).toBe('succeeded')
        expect(toSupportedFileStatuses(result.tree).map((item) => item.name)).toEqual(['beta.txt'])
        expect(result.tree.summary.indexed_file_count).toBe(1)
      }
      const card = page.getByTestId(`${importSelectors.workspaceCardPrefix}-${id}`)
      const expand = card.locator('button[aria-expanded]').first()
      if ((await expand.getAttribute('aria-expanded')) === 'false') await expand.click()
      const files = page.getByTestId(importSelectors.workspaceTree)
      await files.getByText('first', { exact: true }).click()
      await files.getByText('alpha.txt', { exact: true }).waitFor()
      expect((await web())[0]?.index_status).toBe('indexed')

      // 一个本地模型、无在途写入。多模型清理、停止并发写入和对话保留另验。
      const clear = async (confirm: boolean) => {
        await page.getByRole('button', { name: '清空全部索引', exact: true }).click()
        await page.getByRole('menuitem', { name: '清空全部索引' }).click()
        await dialog.getByText('清空全部索引？').waitFor()
        await dialog.getByRole('button', { name: confirm ? /清\s*空/u : /取\s*消/u }).click()
        await dialog.waitFor({ state: 'hidden' })
      }
      await clear(false)
      expect((await tree()).summary.indexed_file_count).toBe(1)
      expect((await web())[0]?.index_status).toBe('indexed')
      await clear(true)
      expect((await tree()).summary.indexed_file_count).toBe(0)
      const remaining = await web()
      expect(remaining).toMatchObject([{ url, index_status: 'needs_index' }])
      expect(remaining[0]?.document_id).toBeFalsy()
      expect(await contents()).toEqual(original)
      expect(await exclusions()).toEqual([first])
      const roots = await page.evaluate(() => window.api.workspaceList())
      return { rootKept: roots.items.length === 1 && roots.items[0]?.id === id }
    },
    assert: async (result, runtime) => {
      await runtime.assertThat(result.rootKept, {
        name: 'clear-keeps-address',
        message: '清空全部索引后保留工作地址。'
      })
    }
  })
}, SETTINGS_REAL_WORKSPACE_E2E_TIMEOUT_MS)
