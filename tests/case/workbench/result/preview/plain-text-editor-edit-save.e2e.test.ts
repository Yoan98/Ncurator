import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_RESULT_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  createTemporaryWorkbenchWorkspace,
  getWorkbenchLocator,
  openWorkbenchWorkspaceFile,
  prepareWorkbenchWorkspaceThroughUi,
  openWorkbenchResourceTab,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'plain-text-editor-edit-save'

const waitForDiskIncludes = async (
  filePath: string,
  needle: string,
  timeout = 10_000
): Promise<boolean> => {
  const deadline = Date.now() + timeout
  while (Date.now() < deadline) {
    if ((await fs.readFile(filePath, 'utf8')).includes(needle)) return true
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
  return false
}

describe('workbench result e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 文件搜索命中、外部删除后的标签保留与磁盘状态。附件失效和比较超时另验。
          'WB-SESSION-008-AC6',
          'WB-PANEL-001-AC4',
          'WB-EDIT-001-AC17',
          'WB-PANEL-001-AC3',
          'WB-EDIT-001-AC3',
          'WB-EDIT-001-AC4',
          'WB-EDIT-001-AC6',
          'WB-EDIT-001-AC10',
          // 仅核对 TXT 和 JSON 文本编辑路径。
          'WB-PANEL-003-AC4'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['preview'],
        description:
          'TXT/JSON 等 UTF-8 普通文本打开即纯文本编辑，输入自动落盘并保留 CRLF 与 BOM、不 markdown 化改写。',
        fixtures: [],
        serviceMode: 'real',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const workspace = await createTemporaryWorkbenchWorkspace(CASE_ID)
          const crlfPath = path.join(workspace.rootPath, 'notes-crlf.txt')
          const jsonPath = path.join(workspace.rootPath, 'config.json')
          const crlfBytes = Buffer.concat([
            Buffer.from([0xef, 0xbb, 0xbf]),
            Buffer.from('line one\r\nline two\r\n', 'utf8')
          ])
          await fs.writeFile(crlfPath, crlfBytes)
          await fs.writeFile(jsonPath, '{\n  "title": "original json"\n}\n', 'utf8')

          await prepareWorkbenchWorkspaceThroughUi(page, {
            rootPath: workspace.rootPath,
            prepareFiles: false
          })
          const panelToggle = getWorkbenchLocator(page, workbenchSelectors.contentPanelToggle)
          if ((await panelToggle.getAttribute('aria-label')) === '展开右侧栏') {
            await panelToggle.click()
          }
          await openWorkbenchResourceTab(runtime, 'file')

          await openWorkbenchWorkspaceFile(runtime, 'notes-crlf.txt')
          const textEditor = getWorkbenchLocator(page, workbenchSelectors.plainTextEditor)
          await textEditor.waitFor({ state: 'visible', timeout: 30_000 })
          await page.waitForFunction(
            (testId) =>
              (
                document.querySelector(`[data-testid="${testId}"]`) as HTMLTextAreaElement | null
              )?.value?.includes('line one'),
            workbenchSelectors.plainTextEditor,
            { timeout: 30_000 }
          )

          await textEditor.fill('line one\nline two\nappended line\n')
          const autoSavedTxt = await waitForDiskIncludes(crlfPath, 'appended line')
          const savedBytes = await fs.readFile(crlfPath)
          const bomPreserved =
            savedBytes[0] === 0xef && savedBytes[1] === 0xbb && savedBytes[2] === 0xbf
          const crlfPreserved = savedBytes.toString('utf8').includes('appended line\r\n')
          const noBareLf = !savedBytes.toString('utf8').match(/(?<!\r)\n/)

          const gutter = getWorkbenchLocator(page, workbenchSelectors.lineNumberOverlay)
          const gutterText = (await gutter.textContent()) || ''
          const lineNumbersShown =
            gutterText.includes('1') && gutterText.includes('2') && gutterText.includes('3')

          await getWorkbenchLocator(page, workbenchSelectors.resourceTabAddButton).click()
          const launcher = page.getByTestId('workbench-new-tab')
          const query = launcher.getByRole('combobox')
          await query.waitFor({ state: 'visible' })
          await runtime.captureScreenshot({ name: 'resource-launcher', message: '新标签页的统一搜索框与浅色图标。' })
          await query.fill('config')
          await launcher.locator('[data-kind="file"]').filter({ hasText: 'config.json' }).first().waitFor()
          await launcher.locator('[data-kind="search"][aria-selected="true"]').waitFor()
          await query.press('ArrowDown')
          await launcher.locator('[data-kind="file"][aria-selected="true"]').waitFor()
          await runtime.captureScreenshot({ name: 'file-search-options', message: '同一输入框展示网页搜索与工作区文件。' })
          await query.fill('config.json')
          await query.press('Enter')
          await launcher.waitFor({ state: 'hidden' })
          const jsonEditor = getWorkbenchLocator(page, workbenchSelectors.plainTextEditor)
          const explorer = page.getByTestId(workbenchSelectors.workspaceExplorerOverlay)
          if (await explorer.isVisible()) {
            await page.getByTestId(workbenchSelectors.workspaceExplorerToggle).click()
            await explorer.waitFor({ state: 'hidden' })
          }
          await page.waitForFunction(
            (testId) =>
              (
                document.querySelector(`[data-testid="${testId}"]`) as HTMLTextAreaElement | null
              )?.value?.includes('original json'),
            workbenchSelectors.plainTextEditor,
            { timeout: 30_000 }
          )
          const jsonValueBefore = await jsonEditor.inputValue()
          await jsonEditor.fill('{\n  "title": "original json",\n  "items": [1, 2]\n}\n')
          const autoSavedJson = await waitForDiskIncludes(jsonPath, '"items"')
          const jsonOnDisk = await fs.readFile(jsonPath, 'utf8')
          const jsonNotMarkdownified =
            jsonOnDisk.includes('"title"') &&
            jsonOnDisk.includes('"items"') &&
            !jsonOnDisk.replace(/[{}[\],:\s]/g, '').includes('#')

          const tabBar = page.getByTestId(workbenchSelectors.resourceTabBar)
          const notes = tabBar.getByRole('button', { name: 'notes-crlf.txt', exact: true })
          const active = tabBar.locator('[aria-current="page"]')
          const tabMenu = page.getByRole('menu', { name: '标签操作' })
          const tooltip = page.getByRole('tooltip').filter({ hasText: 'notes-crlf.txt' })
          await notes.hover()
          await tooltip.waitFor({ state: 'visible' })
          await notes.click({ button: 'right' })
          await tabMenu.waitFor()
          await tooltip.waitFor({ state: 'hidden' })
          expect(await active.innerText()).toBe('config.json')
          expect(
            await notes.evaluate((el) => getComputedStyle(el.querySelector('span')!).userSelect)
          ).toBe('none')
          expect(await page.evaluate(() => window.getSelection()?.toString())).toBe('')
          expect(await tabMenu.evaluate((el) => el === document.activeElement)).toBe(true)
          await runtime.captureScreenshot({
            name: 'file-tab-menu',
            message: '右键未选中文件，保持已有编辑器和活动标签。'
          })
          await jsonEditor.click()
          await tabMenu.waitFor({ state: 'hidden' })
          await jsonEditor.fill('{"title":"saved on close"}')
          await notes.click({ button: 'right' })
          await tabMenu.getByRole('menuitem', { name: '关闭其他' }).click()
          await tabBar.getByText('config.json', { exact: true }).waitFor({ state: 'detached' })
          expect(await active.innerText()).toBe('notes-crlf.txt')
          expect(await fs.readFile(jsonPath, 'utf8')).toContain('saved on close')

          // 在自动保存前模拟外部删除，保留原标签且不得用草稿重建文件。
          await textEditor.fill('尚未保存的变更')
          await fs.unlink(crlfPath)
          await page
            .getByText(/文件已删除|当前文件已不存在，未重新创建文件/)
            .first()
            .waitFor({ timeout: 10000 })
          expect(await active.innerText()).toBe('notes-crlf.txt')
          await expect(fs.access(crlfPath)).rejects.toMatchObject({ code: 'ENOENT' })

          const signals = await runtime.collectSignals()
          return {
            autoSavedTxt,
            bomPreserved,
            crlfPreserved,
            noBareLf,
            lineNumbersShown,
            jsonEditable: jsonValueBefore.includes('original json'),
            autoSavedJson,
            jsonNotMarkdownified,
            writeTextFileCalls: signals.ipcInvokeEntries.filter(
              (entry) => entry.name === 'writeTextFile'
            ).length
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.autoSavedTxt &&
              result.bomPreserved &&
              result.crlfPreserved &&
              result.noBareLf &&
              result.lineNumbersShown &&
              result.jsonEditable &&
              result.autoSavedJson &&
              result.jsonNotMarkdownified &&
              result.writeTextFileCalls >= 2,
            {
              name: 'workbench-plain-text-editor-edit-save-real',
              message:
                'TXT/JSON 打开即纯文本编辑，编辑后自动落盘，保留 UTF-8 BOM 与 CRLF 换行、内容不被 markdown 化改写；每行前显示行号。\n' +
                JSON.stringify(result),
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_RESULT_E2E_TIMEOUT_MS
  )
})
