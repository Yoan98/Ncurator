import { describe, expect, it } from 'vitest'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_RESULT_E2E_TIMEOUT_MS,
  createTemporaryWorkbenchWorkspace,
  openWorkbenchWorkspaceFile,
  prepareWorkbenchWorkspaceThroughUi,
  createPartnerThroughWorkbenchUi,
  navigateToWorkbench,
  openWorkbenchResourceTab,
  startLocalWorkbenchHttpServer,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'workbench-find'
describe('workbench find', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        requirement: 'WB-PANEL-010',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['preview'],
        description: '在当前聊天、文本、Markdown、PDF、幻灯片、工作簿与网页之间切换悬浮查找。',
        fixtures: ['tests/fixtures/workspace'],
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          page.setDefaultTimeout(10000)
          const { rootPath } = await createTemporaryWorkbenchWorkspace(CASE_ID)
          const book = new ExcelJS.Workbook()
          book.addWorksheet('First').getCell('A1').value = 'Budget'
          book.addWorksheet('Second').getCell('A30').value = 'Budget'
          await book.xlsx.writeFile(path.join(rootPath, 'find.xlsx'))
          const workspaceName = 'Find preview'
          await prepareWorkbenchWorkspaceThroughUi(page, {
            rootPath,
            prepareFiles: false
          })
          await createPartnerThroughWorkbenchUi(page, workspaceName)
          await navigateToWorkbench(page)
          const bar = page.locator('[data-workbench-find]')
          const input = bar.getByRole('textbox')
          const count = bar.locator('[aria-live]')
          const check = async (
            file: string,
            ready: string,
            keyword: string,
            expected: string | RegExp
          ) => {
            await openWorkbenchWorkspaceFile(runtime, file)
            if (file.endsWith('.pdf')) {
              const pdfPages = page
                .getByTestId(workbenchSelectors.documentView)
                .locator('[data-pdf-page]')
              await expect.poll(
                () => pdfPages.evaluateAll((pages) => {
                  if (pages.length === 0) return ['PDF pages have not mounted']
                  return pages.flatMap((pdfPage) => {
                    const canvas = pdfPage.querySelector<HTMLCanvasElement>('canvas.react-pdf__Page__canvas')
                    const canvasReady = Boolean(
                      canvas && canvas.width > 0 && getComputedStyle(canvas).visibility === 'visible'
                    )
                    const textLayerReady = Boolean(pdfPage.querySelector('.textLayer .endOfContent'))
                    return canvasReady && textLayerReady
                      ? []
                      : [{ page: pdfPage.getAttribute('data-pdf-page'), canvasReady, textLayerReady }]
                  })
                }),
                { timeout: 60_000 }
              ).toEqual([])
              expect(await pdfPages.first().locator('canvas.react-pdf__Page__canvas').isVisible()).toBe(true)
            }
            await page.locator(ready).first().waitFor({ state: 'visible', timeout: 20000 })
            await page.keyboard.press('Control+f')
            await input.waitFor({ timeout: 5000 })
            if ((await bar.getAttribute('data-workbench-find')) === 'chat')
              await bar.getByRole('button', { name: '在文件中查找…' }).click()
            await input.fill(keyword)
            await expect.poll(() => count.textContent(), { timeout: 5000 }).toMatch(expected)
            expect(await bar.count()).toBe(1)
          }
          const activeTabIcon = () =>
            page
              .getByTestId(workbenchSelectors.resourceTabBar)
              .locator('[aria-current="page"] svg')
              .evaluate((icon) => {
                const { width, height } = icon.getBoundingClientRect()
                return { width, height, color: getComputedStyle(icon).color }
              })
          await check('human-input.txt', '[data-find-mirror]', 'HUMAN', '1/1')
          const fileIcon = await activeTabIcon()
          expect(Math.abs(fileIcon.width - 16)).toBeLessThanOrEqual(0.05)
          expect(Math.abs(fileIcon.height - 16)).toBeLessThanOrEqual(0.05)
          await bar.getByRole('button', { name: '搜索聊天…' }).click()
          await expect.poll(() => count.textContent(), { timeout: 5000 }).toBe('0/0')
          expect(await input.inputValue()).toBe('HUMAN')
          await bar.getByRole('button', { name: '在文件中查找…' }).click()
          await input.fill('.')
          await expect.poll(() => count.textContent(), { timeout: 5000 }).toBe('1/2')
          await input.fill('[')
          await expect.poll(() => count.textContent(), { timeout: 5000 }).toBe('0/0')
          await input.press('Escape')
          await check(
            'workbench-preview.md',
            '.vditor-ir .vditor-reset',
            'cedar-markdown-preview-442',
            '1/1'
          )
          await input.press('Escape')
          await check(
            '学习笔记/深度学习.pdf',
            '.react-pdf__Page__textContent span:visible',
            '学习',
            /^1\/[1-9]\d*$/
          )
          await input.press('Escape')
          await check('品牌策略提案.pptx', '[data-ppt-interactive]', '2002', '1/1')
          await expect
            .poll(() => page.locator('[data-ppt-interactive]').textContent())
            .toContain('2002')
          await input.press('Escape')
          await check('find.xlsx', '[data-excel-ready="true"]', 'Budget', '1/2')
          await runtime.captureScreenshot({
            name: 'find-workbook',
            message: '工作簿上方的悬浮查找栏和跨表匹配数量。'
          })
          await input.press('Shift+Enter')
          await expect.poll(() => count.textContent(), { timeout: 5000 }).toBe('2/2')
          await input.press('Enter')
          await expect.poll(() => count.textContent(), { timeout: 5000 }).toBe('1/2')
          await input.press('Escape')
          const server = await startLocalWorkbenchHttpServer(`
            <body>alpha find alpha<script>
              document.title = localStorage.getItem('test-visit') ? 'Returning' : 'Fresh'
              localStorage.setItem('test-visit', '1')
            </script></body>
          `)
          runtime.registerResource({
            name: 'find-server',
            phase: 'before-app-close',
            dispose: () => server.close()
          })
          await openWorkbenchResourceTab(runtime, 'browser')
          expect(await activeTabIcon()).toEqual(fileIcon)
          const openMenu = async () => {
            const next = runtime.electronApp.waitForEvent('window', {
              timeout: 6000,
              predicate: (window) => !window.url().startsWith(server.url)
            })
            const trigger = page.getByTestId(workbenchSelectors.browserMenu)
            await trigger.click()
            const popup = await next
            await popup.waitForLoadState('domcontentloaded')
            const buttonBox = await trigger.boundingBox()
            const menuBox = await popup.getByRole('menu').boundingBox()
            const native = await runtime.electronApp.browserWindow(popup)
            const bounds = await native.evaluate((window) => {
              const parent = window.getParentWindow()
              if (!parent) throw new Error('missing parent for browser menu')
              return {
                owner: parent.getContentBounds(),
                menu: window.getContentBounds(),
                scale: parent.webContents.getZoomFactor(),
                menuScale: window.webContents.getZoomFactor()
              }
            })
            await native.dispose()
            if (!buttonBox || !menuBox) throw new Error('browser menu geometry unavailable')
            expect(bounds.menuScale).toBeCloseTo(bounds.scale, 4)
            const buttonRight = bounds.owner.x + (buttonBox.x + buttonBox.width) * bounds.scale
            const menuRight = bounds.menu.x + (menuBox.x + menuBox.width) * bounds.menuScale
            const buttonBottom = bounds.owner.y + (buttonBox.y + buttonBox.height) * bounds.scale
            const menuTop = bounds.menu.y + menuBox.y * bounds.menuScale
            expect(Math.abs(buttonRight - menuRight)).toBeLessThanOrEqual(2)
            expect(Math.abs(menuTop - buttonBottom - 4 * bounds.scale)).toBeLessThanOrEqual(2)
            expect(bounds.menu.x + bounds.menu.width).toBeLessThanOrEqual(
              bounds.owner.x + bounds.owner.width
            )
            expect(bounds.menu.x).toBeGreaterThanOrEqual(bounds.owner.x)
            expect(menuRight).toBeLessThan(bounds.owner.x + bounds.owner.width)
            expect(await popup.locator('a[href*="://import"]').count()).toBe(0)
            expect(await popup.getByText('导入浏览器数据').count()).toBe(0)
            expect(await page.getByRole('dialog').count()).toBe(0)
            return popup
          }
          const openClearDialog = async () => {
            const popup = await openMenu()
            await popup.getByText('清除浏览数据…', { exact: true }).click()
            const modal = page.getByRole('dialog')
            await modal.getByText('清除浏览数据？', { exact: true }).waitFor()
            return modal
          }
          const emptyClear = await openClearDialog()
          await emptyClear.getByRole('button', { name: /取\s*消/ }).click()
          await emptyClear.waitFor({ state: 'hidden' })
          const address = page.getByRole('textbox', { name: '浏览器地址' })
          await address.fill(server.url)
          await address.press('Enter')
          await expect.poll(() => address.inputValue()).toBe(server.url)
          await page.getByText(new URL(server.url).host, { exact: true }).first().waitFor()
          await expect
            .poll(
              () =>
                runtime.electronApp.evaluate(
                  ({ webContents }, url) =>
                    webContents
                      .getAllWebContents()
                      .some((item) => item.getURL() === url && !item.isLoadingMainFrame()),
                  server.url
                ),
              { timeout: 5000 }
            )
            .toBe(true)
          await expect
            .poll(() =>
              page
                .getByTestId(workbenchSelectors.browserProgress)
                .evaluate((el) => getComputedStyle(el).opacity)
            )
            .toBe('0')
          await runtime.captureScreenshot({
            name: 'browser-toolbar',
            message: '内置浏览器导航、地址栏与独立菜单入口。'
          })
          const menu = await openMenu()
          await menu.getByRole('link', { name: '放大页面' }).click({ timeout: 5000 })
          await menu.getByText('110%', { exact: true }).waitFor({ timeout: 5000 })
          await menu.getByRole('link', { name: '恢复页面缩放为 100%' }).click({ timeout: 5000 })
          await menu.getByText('100%', { exact: true }).waitFor({ timeout: 5000 })
          await menu.getByText('在页面中查找', { exact: true }).click({ timeout: 5000 })
          await input.fill('alpha')
          await expect.poll(() => count.textContent(), { timeout: 5000 }).toBe('1/2')
          await input.press('Enter')
          await expect.poll(() => count.textContent(), { timeout: 5000 }).toBe('2/2')
          await input.press('Escape')
          const title = () =>
            runtime.electronApp.evaluate(
              ({ webContents }, url) =>
                webContents
                  .getAllWebContents()
                  .find((item) => item.getURL() === url && !item.isLoadingMainFrame())
                  ?.getTitle(),
              server.url
            )
          await expect.poll(title).toBe('Fresh')
          await page
            .getByTestId(workbenchSelectors.browserPanel)
            .getByRole('button', { name: '刷新' })
            .click()
          await expect.poll(title).toBe('Returning')
          const modal = await openClearDialog()
          await modal.getByRole('button', { name: /^清\s*除$/ }).click()
          await modal.waitFor({ state: 'hidden' })
          await expect.poll(title).toBe('Fresh')
          return { barClosed: (await bar.count()) === 0 }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(result.barClosed, {
            name: 'find-scopes',
            message: '三类查找共用浮层，关闭后不保留入口。'
          })
        }
      })
    },
    WORKBENCH_RESULT_E2E_TIMEOUT_MS
  )
})
