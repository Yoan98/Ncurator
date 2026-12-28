import { describe, expect, it } from 'vitest'
import type { Event } from 'electron'
import {
  partnerMemorySelectors,
  windowSelectors
} from '../../../../../src/renderer/src/testing/selectors'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_E2E_TIMEOUT_MS,
  createPartnerThroughWorkbenchUi,
  ensureWorkbenchContentPanelExpanded,
  getWorkbenchLocator,
  getWorkbenchPrefixLocator,
  navigateToWorkbench,
  openWorkbenchResourceTab,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'right-panel-layout-and-tabs'

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 验空会话无时间导轨、自动建页与搜索候选。多日期及文件精确匹配另验。
          'WB-PANEL-001-AC4',
          'WB-SESSION-016-AC4',
          'WB-PANEL-001-AC10',
          'WB-PANEL-001-AC9',
          'WB-COMPOSER-009-AC11',
          'WB-CORE-008-AC1',
          'WB-PANEL-001-AC6',
          'WB-PANEL-001-AC7',
          'WB-PANEL-001-AC3',
          // 核对初始面板和菜单前后的视口尺寸，未测完整动画与多屏边界。
          'WB-PANEL-001-AC8',
          'WB-PANEL-004-AC7'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['scope'],
        description:
          '验证空会话输入区、右侧动态 Tab 拖拽区、横向滚动、原生窗口层分离和浏览器缩放菜单。',
        fixtures: [],
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          await navigateToWorkbench(page, { waitForSessionListText: false })
          await createPartnerThroughWorkbenchUi(page, '右侧栏布局伙伴')

          // Empty-composer geometry must be measured with a partner selected and the
          // right panel collapsed (full main-pane height). Partner create collapses it.
          await page.waitForFunction((testId) => {
            const shell = document.querySelector(`[data-testid="${testId}"]`)
            return shell === null
          }, workbenchSelectors.contentPanelShell)
          await getWorkbenchLocator(page, workbenchSelectors.input).waitFor({ state: 'visible' })
          await getWorkbenchLocator(page, workbenchSelectors.composerShell)
            .getByText('内容由 AI 生成，请注意甄别', { exact: true })
            .waitFor({ state: 'visible' })

          const emptyLayout = await page.evaluate((selectors) => {
            const shell = document.querySelector(`[data-testid="${selectors.composerShell}"]`)
            const input = document.querySelector(`[data-testid="${selectors.input}"]`)
            const main = document.querySelector('.nc-main-pane')
            if (!(shell instanceof HTMLElement) || !(input instanceof HTMLElement) || !main) {
              return null
            }
            const shellRect = shell.getBoundingClientRect()
            const inputRect = input.getBoundingClientRect()
            const mainRect = main.getBoundingClientRect()
            return {
              shellDisplay: getComputedStyle(shell).display,
              inputCenterY: inputRect.top + inputRect.height / 2,
              mainCenterY: mainRect.top + mainRect.height / 2,
              shellHeight: shellRect.height,
              mainHeight: mainRect.height
            }
          }, workbenchSelectors)

          const initialShellCount = await getWorkbenchLocator(
            page,
            workbenchSelectors.contentPanelShell
          ).count()

          const readTitlebarIcons = async () =>
            page.evaluate(
              (ids) => {
                const memory = document
                  .querySelector(`[data-testid="${ids.memory}"]`)!
                  .getBoundingClientRect()
                return [ids.left, ids.right, ids.memory, ids.create, ids.add]
                  .filter((id) => document.querySelector(`[data-testid="${id}"]`))
                  .map((id) => {
                    const icon = document.querySelector(`[data-testid="${id}"] svg`)!
                    const rect = icon.getBoundingClientRect()
                    const button = icon.closest('button')!
                    const buttonRect = button.getBoundingClientRect()
                    const alignedBar =
                      id === ids.left && document.querySelector('.nc-window-frame-windows')
                        ? document
                            .querySelector('.nc-left-titlebar-chrome')!
                            .getBoundingClientRect()
                        : memory
                    return {
                      width: rect.width,
                      height: rect.height,
                      expectedSize: 18,
                      color: getComputedStyle(icon).color,
                      expectedColor: getComputedStyle(
                        document.querySelector('.nc-sidebar-new-chat svg')!
                      ).color,
                      buttonWidth: buttonRect.width,
                      buttonHeight: buttonRect.height,
                      isTitlebarButton: id !== ids.create,
                      isNativeButton:
                        id === ids.left && !!document.querySelector('.nc-window-frame-windows'),
                      centerOffset:
                        id === ids.create
                          ? 0
                          : rect.top + rect.height / 2 - alignedBar.top - alignedBar.height / 2
                    }
                  })
              },
              {
                memory: partnerMemorySelectors.trigger,
                left: workbenchSelectors.partnersToggle,
                right: workbenchSelectors.contentPanelToggle,
                create: workbenchSelectors.newPartnerButton,
                add: workbenchSelectors.resourceTabAddButton
              }
            )
          await page.mouse.move(500, 300)
          const emptyTitlebarIcons = await readTitlebarIcons()

          await ensureWorkbenchContentPanelExpanded(page)
          const tabs = getWorkbenchPrefixLocator(page, workbenchSelectors.resourceTabPrefix)
          const newTab = page.getByTestId('workbench-new-tab')
          const assertDefaultTab = async () => {
            await newTab.getByRole('combobox').waitFor({ state: 'visible' })
            expect(await tabs.count()).toBe(1)
            expect(await tabs.locator('[aria-current="page"]').textContent()).toBe('新标签页')
          }
          await assertDefaultTab()
          expect(await page.getByTestId(workbenchSelectors.conversationOutline).count()).toBe(0)
          const search = newTab.getByRole('combobox')
          await search.fill('测试检索候选')
          await newTab.locator('[data-kind="search"][aria-selected="true"]').waitFor({ timeout: 5000 })
          await search.press('Escape')
          await newTab.locator('[data-kind="search"][aria-selected="true"]').waitFor({ state: 'hidden' })
          await search.clear()
          const firstTabId = await tabs.first().getAttribute('data-testid')
          await tabs.first().locator('button[aria-label^="关闭 "]').click()
          await getWorkbenchLocator(page, workbenchSelectors.contentPanelShell).waitFor({
            state: 'detached'
          })
          await ensureWorkbenchContentPanelExpanded(page)
          await assertDefaultTab()
          expect(await tabs.first().getAttribute('data-testid')).not.toBe(firstTabId)
          await page.mouse.move(500, 300)
          await page.waitForTimeout(300)
          const expandedTitlebarIcons = await readTitlebarIcons()
          await runtime.assertThat(
            [...emptyTitlebarIcons, ...expandedTitlebarIcons].every(
              (icon) =>
                Math.abs(icon.width - icon.expectedSize) <= 0.05 &&
                Math.abs(icon.height - icon.expectedSize) <= 0.05 &&
                Math.abs(icon.centerOffset) < 1 &&
                (!icon.isTitlebarButton ||
                  icon.isNativeButton ||
                  (Math.abs(icon.buttonWidth - 32) <= 0.05 &&
                    Math.abs(icon.buttonHeight - 32) <= 0.05)) &&
                icon.color === icon.expectedColor
            ),
            {
              name: 'empty-and-expanded-titlebar-icon-alignment',
              message:
                '空会话与资源展开态的操作图标统一 18px 和中灰色；顶栏按钮统一 32px 并纵向居中。',
              data: { emptyTitlebarIcons, expandedTitlebarIcons }
            }
          )
          await runtime.captureScreenshot({
            name: 'workbench-titlebar-icon-alignment',
            message: '左右折叠图标与记忆入口对齐。'
          })
          const windowHandle = await runtime.electronApp.browserWindow(page)
          const cursorObserver = await windowHandle.evaluateHandle((window) => {
            const events: string[] = []
            const listener = (_event: Event, type: string) => events.push(type)
            window.webContents.on('cursor-changed', listener)
            return {
              events,
              dispose: () => {
                window.webContents.off('cursor-changed', listener)
              }
            }
          })
          const inspectResizeHandles = async () => {
            const result: { testId: string; cursor: string; hitTestId: string | null }[] = []
            for (const testId of [
              workbenchSelectors.sidebarResizer,
              workbenchSelectors.contentPanelResizer
            ]) {
              const point = await getWorkbenchLocator(page, testId).evaluate((element) => {
                const rect = element.getBoundingClientRect()
                return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
              })
              await page.mouse.move(point.x - 15, point.y)
              await page.mouse.move(point.x, point.y, { steps: 2 })
              const hit = await page.evaluate((point) => {
                const element = document.elementFromPoint(point.x, point.y)
                return {
                  cursor: element ? getComputedStyle(element).cursor : '',
                  hitTestId: element?.getAttribute('data-testid') || null
                }
              }, point)
              result.push({ testId, ...hit })
            }
            return result
          }
          const fileResizeHandles = await inspectResizeHandles()
          const launcher = await openWorkbenchResourceTab(runtime, 'browser')

          await tabs.first().waitFor({ state: 'visible' })
          const browserResizeHandles = await inspectResizeHandles()
          const nativeResizeCursors = await cursorObserver.evaluate((observer) => observer.events)
          await cursorObserver.evaluate((observer) => observer.dispose())
          await cursorObserver.dispose()
          await runtime.assertThat(
            [...fileResizeHandles, ...browserResizeHandles].every(
              (handle) => handle.hitTestId === handle.testId && handle.cursor === 'ew-resize'
            ) && nativeResizeCursors.includes('ew-resize'),
            {
              name: 'resize-handles-hit-test-and-cursor',
              message: '两条分隔线的透明热区应命中拖动控件并显示水平调整光标。',
              data: { fileResizeHandles, browserResizeHandles, nativeResizeCursors }
            }
          )
          const panelWidth = await getWorkbenchLocator(
            page,
            workbenchSelectors.contentPanelShell
          ).evaluate((element) => element.getBoundingClientRect().width)
          const resizePoint = await getWorkbenchLocator(
            page,
            workbenchSelectors.contentPanelResizer
          ).evaluate((element) => {
            const rect = element.getBoundingClientRect()
            return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
          })
          await page.mouse.move(resizePoint.x, resizePoint.y)
          await page.mouse.down()
          await page.mouse.move(resizePoint.x + panelWidth - 440, resizePoint.y, { steps: 10 })
          await page.mouse.up()
          await page.waitForFunction((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`)
            return (
              element instanceof HTMLElement &&
              Math.abs(element.getBoundingClientRect().width - 440) < 2
            )
          }, workbenchSelectors.contentPanelShell)
          const readTabDragLayout = async () =>
            await page.evaluate(
              (selectors) => {
                const tabbar = document.querySelector(
                  `[data-testid="${selectors.workbench.resourceTabBar}"]`
                )
                const scroller = document.querySelector(
                  `[data-testid="${selectors.workbench.resourceTabScroller}"]`
                )
                const dragRegion = document.querySelector(
                  `[data-testid="${selectors.workbench.resourceTabDragRegion}"]`
                )
                const addButton = document.querySelector(
                  `[data-testid="${selectors.workbench.resourceTabAddButton}"]`
                )
                const toggle = document.querySelector(
                  `[data-testid="${selectors.workbench.contentPanelToggle}"]`
                )
                if (
                  !(tabbar instanceof HTMLElement) ||
                  !(scroller instanceof HTMLElement) ||
                  !(dragRegion instanceof HTMLElement) ||
                  !(addButton instanceof HTMLElement) ||
                  !(toggle instanceof HTMLElement)
                ) {
                  return null
                }

                const dragRect = dragRegion.getBoundingClientRect()
                const addRect = addButton.getBoundingClientRect()
                const toggleRect = toggle.getBoundingClientRect()
                const hit =
                  dragRect.width > 2
                    ? document.elementFromPoint(
                        dragRect.left + dragRect.width / 2,
                        dragRect.top + dragRect.height / 2
                      )
                    : null
                const nativeChrome = document.querySelector(
                  `[data-testid="${selectors.window.nativeChrome}"]`
                )
                const nativeChromeRect =
                  nativeChrome instanceof HTMLElement ? nativeChrome.getBoundingClientRect() : null

                return {
                  platform: navigator.userAgent.toLowerCase().includes('windows')
                    ? 'win32'
                    : 'other',
                  tabbarTop: tabbar.getBoundingClientRect().top,
                  tabbarHeight: tabbar.getBoundingClientRect().height,
                  appRegion: getComputedStyle(dragRegion).getPropertyValue('-webkit-app-region'),
                  pointerEvents: getComputedStyle(dragRegion).pointerEvents,
                  dragWidth: dragRect.width,
                  dragHeight: dragRect.height,
                  dragRight: dragRect.right,
                  dragLeft: dragRect.left,
                  gap: addRect.left - scroller.getBoundingClientRect().right,
                  hitTestId: hit?.closest<HTMLElement>('[data-testid]')?.dataset.testid || null,
                  addLeft: addRect.left,
                  addRight: addRect.right,
                  toggleLeft: toggleRect.left,
                  toggleRight: toggleRect.right,
                  scrollWidth: scroller.scrollWidth,
                  clientWidth: scroller.clientWidth,
                  nativeChrome:
                    nativeChromeRect === null
                      ? null
                      : {
                          height: nativeChromeRect.height,
                          bottom: nativeChromeRect.bottom
                        }
                }
              },
              { workbench: workbenchSelectors, window: windowSelectors }
            )

          await page.waitForFunction((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`)
            return element instanceof HTMLElement && element.getBoundingClientRect().width > 40
          }, workbenchSelectors.resourceTabDragRegion)
          const sparseDragLayout = await readTabDragLayout()

          for (let index = 0; index < 7; index += 1) {
            await openWorkbenchResourceTab(runtime, 'browser')
          }

          await tabs.nth(7).waitFor({ state: 'visible' })
          await page.waitForFunction((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`)
            return element instanceof HTMLElement && element.getBoundingClientRect().width <= 1
          }, workbenchSelectors.resourceTabDragRegion)
          const denseDragLayout = await readTabDragLayout()
          const scroller = getWorkbenchLocator(page, workbenchSelectors.resourceTabScroller)
          await page.waitForFunction((testId) => {
            const strip = document.querySelector(`[data-testid="${testId}"]`)
            return (
              strip &&
              strip.scrollLeft > 0 &&
              strip.scrollWidth - strip.clientWidth - strip.scrollLeft <= 1
            )
          }, workbenchSelectors.resourceTabScroller)
          // Electron 用未裁切的矩形计算窗口拖动区。仅检查标题栏的 elementFromPoint 会漏掉滚出视口的 Tab。
          const clippedTabs = await scroller.evaluate((strip) => {
            const left = strip.getBoundingClientRect().left
            const clipped = [...strip.querySelectorAll('*')].filter(
              (element) => element.getBoundingClientRect().left < left - 1
            )
            return {
              hasButton: clipped.some((element) => element instanceof HTMLButtonElement),
              regions: [
                ...new Set(
                  clipped.map((element) =>
                    getComputedStyle(element).getPropertyValue('-webkit-app-region')
                  )
                )
              ]
            }
          })
          expect(clippedTabs).toEqual({ hasButton: true, regions: ['none'] })
          const tabStyles = await tabs.evaluateAll((nodes) =>
            nodes.map((node) => {
              const title = node.querySelector('button')!
              const icon = title.querySelector('svg')!
              return {
                icon: icon.getBoundingClientRect().width,
                height: node.getBoundingClientRect().height,
                color: getComputedStyle(icon).color,
                kind: icon.getAttribute('data-file-icon')
              }
            })
          )
          expect(tabStyles).toHaveLength(8)
          for (const tab of tabStyles) {
            expect(Math.abs(tab.icon - 16)).toBeLessThanOrEqual(0.05)
            expect(Math.abs(tab.height - 28)).toBeLessThanOrEqual(0.05)
            expect(tab.kind).toBe('web')
            expect(tab.color).toBe('rgb(131, 132, 128)')
          }

          const tabMenu = page.getByRole('menu', { name: '标签操作' })
          const others = tabMenu.getByRole('menuitem', { name: '关闭其他' })
          const all = tabMenu.getByRole('menuitem', { name: '关闭全部' })
          const keep = tabs.nth(6).locator('button').first()
          const keepId = await tabs.nth(6).getAttribute('data-testid')
          await keep.click({ button: 'right' })
          await tabMenu.waitFor()
          expect(await tabMenu.getByRole('menuitem').allTextContents()).toEqual([
            '关闭其他',
            '关闭全部'
          ])
          expect(await tabs.nth(7).locator('[aria-current="page"]').count()).toBe(1)
          const menuBounds = (await tabMenu.boundingBox())!
          const webBounds = (await page
            .getByTestId(workbenchSelectors.browserViewport)
            .boundingBox())!
          expect(menuBounds.y + menuBounds.height).toBeLessThanOrEqual(webBounds.y)
          expect(menuBounds.x + menuBounds.width).toBeLessThanOrEqual(
            await page.evaluate(() => innerWidth)
          )
          await others.click()
          await tabs.nth(1).waitFor({ state: 'detached' })
          expect(await tabs.first().getAttribute('data-testid')).toBe(keepId)
          const remaining = tabs.first().locator('[aria-current="page"]')
          await remaining.press('Shift+F10')
          await tabMenu.waitFor()
          expect(await others.isDisabled()).toBe(true)
          await page.keyboard.press('ArrowDown')
          expect(await all.evaluate((el) => el === document.activeElement)).toBe(true)
          await page.keyboard.press('Escape')
          await tabMenu.waitFor({ state: 'hidden' })
          expect(await remaining.evaluate((el) => el === document.activeElement)).toBe(true)
          await page.waitForFunction((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`)
            return element instanceof HTMLElement && element.getBoundingClientRect().width > 40
          }, workbenchSelectors.resourceTabDragRegion)
          const recoveredDragLayout = await readTabDragLayout()

          for (let index = 0; index < 7; index += 1) {
            await openWorkbenchResourceTab(runtime, 'browser')
          }
          await tabs.nth(7).waitFor({ state: 'visible' })
          // Playwright clicks scroll their target into view. Check auto-scroll before clicking.
          await expect
            .poll(() =>
              scroller.evaluate((bar) => {
                const active = bar.querySelector('[aria-current="page"]')?.getBoundingClientRect()
                const bounds = bar.getBoundingClientRect()
                return Boolean(
                  active &&
                  bar.scrollLeft > 0 &&
                  active.left >= bounds.left - 1 &&
                  active.right <= bounds.right + 1
                )
              })
            )
            .toBe(true)
          await tabs.first().click()
          await page.waitForFunction((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`)
            return element instanceof HTMLElement && element.scrollLeft <= 1
          }, workbenchSelectors.resourceTabScroller)
          const scrollBefore = await scroller.evaluate((element) => element.scrollLeft)
          await scroller.dispatchEvent('wheel', { deltaY: 180, bubbles: true, cancelable: true })
          await page.waitForFunction(
            (input) => {
              const element = document.querySelector(`[data-testid="${input.testId}"]`)
              return element instanceof HTMLElement && element.scrollLeft > input.before
            },
            { testId: workbenchSelectors.resourceTabScroller, before: scrollBefore }
          )

          const chromeLayout = await page.evaluate((selectors) => {
            const tabbar = document.querySelector(`[data-testid="${selectors.resourceTabBar}"]`)
            const scrollerElement = document.querySelector(
              `[data-testid="${selectors.resourceTabScroller}"]`
            )
            const toggle = document.querySelector(`[data-testid="${selectors.contentPanelToggle}"]`)
            if (
              !(tabbar instanceof HTMLElement) ||
              !(scrollerElement instanceof HTMLElement) ||
              !(toggle instanceof HTMLElement)
            ) {
              return null
            }
            const tabbarRect = tabbar.getBoundingClientRect()
            const toggleRect = toggle.getBoundingClientRect()
            return {
              tabbarHeight: tabbarRect.height,
              tabbarBorderBottom: getComputedStyle(tabbar).borderBottomWidth,
              toggleInsideTabbar:
                toggleRect.left >= tabbarRect.left && toggleRect.right <= tabbarRect.right,
              toggleAppRegion: getComputedStyle(toggle).getPropertyValue('-webkit-app-region'),
              scrollWidth: scrollerElement.scrollWidth,
              clientWidth: scrollerElement.clientWidth,
              scrollLeft: scrollerElement.scrollLeft
            }
          }, workbenchSelectors)

          const browserPanel = getWorkbenchLocator(page, workbenchSelectors.browserPanel)
          const browserGoButtonVisible = await browserPanel
            .getByRole('button', { name: '前往' })
            .isVisible()
          const activeBrowserTestId = await tabs.nth(7).getAttribute('data-testid')
          const activeBrowserTabId = activeBrowserTestId?.split('-browser-').at(-1) || ''
          const browserViewport = getWorkbenchLocator(page, workbenchSelectors.browserViewport)
          const viewportBeforeMenu = await browserViewport.boundingBox()
          const zoomBeforeMenu = await page.evaluate(
            async (tabId) => window.api.browserPanelStateGet({ tabId }),
            activeBrowserTabId
          )
          const browserMenuButton = browserPanel.getByRole('button', {
            name: '更多浏览器操作'
          })
          const readNativeChildCount = async () =>
            await runtime.electronApp.evaluate(({ BrowserWindow }) => {
              const mainWindow = BrowserWindow.getAllWindows().find(
                (candidate) => candidate.getParentWindow() === null
              )
              return mainWindow?.contentView.children.length || 0
            })
          const nativeChildCountBeforeMenu = await readNativeChildCount()
          const browserMenuWindowPromise = runtime.electronApp.waitForEvent('window')
          await browserMenuButton.click()
          const browserMenuPage = await browserMenuWindowPromise
          await browserMenuPage.waitForLoadState('domcontentloaded')
          await page.waitForFunction(
            (testId) =>
              document.querySelector(`[data-testid="${testId}"]`)?.getAttribute('aria-expanded') ===
              'true',
            workbenchSelectors.browserMenu
          )
          const viewportDuringMenu = await browserViewport.boundingBox()
          const nativeChildCountDuringMenu = await readNativeChildCount()
          const zoomOutControl = browserMenuPage.getByRole('link', { name: '缩小页面' })
          const zoomResetControl = browserMenuPage.getByRole('link', {
            name: '恢复页面缩放为 100%'
          })
          const zoomInControl = browserMenuPage.getByRole('link', { name: '放大页面' })
          const zoomControlBoxes = await Promise.all([
            zoomOutControl.boundingBox(),
            zoomResetControl.boundingBox(),
            zoomInControl.boundingBox()
          ])
          await zoomOutControl.click()
          await page.waitForFunction(
            async (tabId) =>
              (await window.api.browserPanelStateGet({ tabId })).state?.zoomPercent === 90,
            activeBrowserTabId
          )
          const menuStayedOpenAfterZoom = !browserMenuPage.isClosed()
          await zoomResetControl.click()
          await page.waitForFunction(
            async (tabId) =>
              (await window.api.browserPanelStateGet({ tabId })).state?.zoomPercent === 100,
            activeBrowserTabId
          )
          const zoomDuringMenu = await page.evaluate(
            async (tabId) => window.api.browserPanelStateGet({ tabId }),
            activeBrowserTabId
          )
          const menuClosed = browserMenuPage.waitForEvent('close')
          const browserMenuWindow = await runtime.electronApp.browserWindow(browserMenuPage)
          await browserMenuWindow.evaluate((window) => {
            window.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'ESCAPE' })
          })
          await browserMenuWindow.dispose()
          await menuClosed
          await page.waitForFunction(
            (testId) =>
              document.querySelector(`[data-testid="${testId}"]`)?.getAttribute('aria-expanded') ===
              'false',
            workbenchSelectors.browserMenu
          )
          const viewportAfterMenu = await browserViewport.boundingBox()
          const zoomAfterMenu = await page.evaluate(
            async (tabId) => window.api.browserPanelStateGet({ tabId }),
            activeBrowserTabId
          )

          const collapseToggle = getWorkbenchLocator(page, workbenchSelectors.contentPanelToggle)
          await collapseToggle.hover()
          const hoverOverflow = await page.evaluate(() => ({
            horizontal: document.documentElement.scrollWidth > window.innerWidth,
            vertical: document.documentElement.scrollHeight > window.innerHeight
          }))
          await collapseToggle.click()
          const shellPresentDuringExit =
            (await getWorkbenchLocator(page, workbenchSelectors.contentPanelShell).count()) === 1
          await page.waitForFunction((testId) => {
            const shell = document.querySelector(`[data-testid="${testId}"]`)
            return shell === null
          }, workbenchSelectors.contentPanelShell)
          const restoreButtonRightOffset = await getWorkbenchLocator(
            page,
            workbenchSelectors.contentPanelToggle
          ).evaluate((element) => window.innerWidth - element.getBoundingClientRect().right)
          await getWorkbenchLocator(page, workbenchSelectors.contentPanelToggle).click()
          await page.waitForFunction((testId) => {
            const shell = document.querySelector(`[data-testid="${testId}"]`)
            return shell instanceof HTMLElement && shell.getBoundingClientRect().width > 100
          }, workbenchSelectors.contentPanelShell)

          const tabCount = await tabs.count()
          const ownerId = zoomAfterMenu.state!.ownerId
          const listBrowsers = () =>
            page.evaluate(
              async (owner) => (await window.api.browserTabList({ ownerId: owner })).tabs.length,
              ownerId
            )
          expect(await listBrowsers()).toBe(tabCount)
          await tabs.first().click({ button: 'right' })
          await all.click()
          await page
            .getByTestId(workbenchSelectors.contentPanelShell)
            .waitFor({ state: 'detached' })
          expect(await listBrowsers()).toBe(0)
          await ensureWorkbenchContentPanelExpanded(page)
          await assertDefaultTab()

          return {
            emptyLayout,
            initialShellCount,
            launcher,
            tabCount,
            sparseDragLayout,
            denseDragLayout,
            recoveredDragLayout,
            chromeLayout,
            browserMenuLayout: {
              viewportBeforeMenu,
              viewportDuringMenu,
              viewportAfterMenu,
              nativeChildCountBeforeMenu,
              nativeChildCountDuringMenu,
              zoomControlBoxes,
              menuStayedOpenAfterZoom,
              zoomBeforeMenu: zoomBeforeMenu.state?.zoomPercent ?? null,
              zoomDuringMenu: zoomDuringMenu.state?.zoomPercent ?? null,
              zoomAfterMenu: zoomAfterMenu.state?.zoomPercent ?? null
            },
            browserGoButtonVisible,
            hoverOverflow,
            shellPresentDuringExit,
            restoreButtonRightOffset
          }
        },
        assert: async (result, runtime) => {
          const windowsChromeSeparated =
            result.sparseDragLayout?.platform !== 'win32' ||
            (result.sparseDragLayout.nativeChrome !== null &&
              Math.round(result.sparseDragLayout.nativeChrome.height) === 36 &&
              result.sparseDragLayout.tabbarTop >= result.sparseDragLayout.nativeChrome.bottom)

          await runtime.assertThat(
            result.emptyLayout !== null &&
              result.initialShellCount === 0 &&
              result.emptyLayout.shellDisplay === 'flex' &&
              Math.abs(result.emptyLayout.inputCenterY - result.emptyLayout.mainCenterY) <
                result.emptyLayout.mainHeight * 0.25 &&
              result.emptyLayout.shellHeight > result.emptyLayout.mainHeight * 0.6,
            {
              name: 'empty-composer-remains-centered',
              message: '空会话输入框必须位于主工作区中部，且居中容器占据可用高度。',
              data: result.emptyLayout
            }
          )
          await runtime.assertThat(
            result.sparseDragLayout !== null &&
              result.sparseDragLayout.appRegion === 'drag' &&
              result.sparseDragLayout.pointerEvents === 'auto' &&
              Math.round(result.sparseDragLayout.tabbarHeight) === 44 &&
              Math.round(result.sparseDragLayout.dragHeight) === 44 &&
              result.sparseDragLayout.dragWidth > 40 &&
              result.sparseDragLayout.hitTestId === workbenchSelectors.resourceTabDragRegion &&
              result.sparseDragLayout.gap <= 8 &&
              result.sparseDragLayout.dragLeft >= result.sparseDragLayout.addRight - 0.05 &&
              result.sparseDragLayout.dragRight <= result.sparseDragLayout.toggleLeft + 0.05 &&
              result.denseDragLayout !== null &&
              result.denseDragLayout.appRegion === 'drag' &&
              result.denseDragLayout.dragWidth <= 1 &&
              result.denseDragLayout.scrollWidth > result.denseDragLayout.clientWidth &&
              result.recoveredDragLayout !== null &&
              result.recoveredDragLayout.dragWidth > 40 &&
              result.recoveredDragLayout.hitTestId === workbenchSelectors.resourceTabDragRegion &&
              windowsChromeSeparated,
            {
              name: 'right-panel-empty-space-is-dynamically-draggable',
              message:
                '右侧 Tab 后的空白区必须可拖拽；Tab 溢出时拖拽区应收缩，关闭 Tab 后应自动恢复，并位于 Windows 原生窗口层下方。',
              data: {
                sparse: result.sparseDragLayout,
                dense: result.denseDragLayout,
                recovered: result.recoveredDragLayout
              }
            }
          )
          await runtime.assertThat(
            result.launcher.fileVisible &&
              result.launcher.browserVisible &&
              result.tabCount === 8 &&
              result.chromeLayout !== null &&
              Math.round(result.chromeLayout.tabbarHeight) === 44 &&
              result.chromeLayout.tabbarBorderBottom === '0px' &&
              result.chromeLayout.toggleInsideTabbar &&
              result.chromeLayout.toggleAppRegion === 'no-drag' &&
              result.chromeLayout.scrollWidth > result.chromeLayout.clientWidth &&
              result.chromeLayout.scrollLeft > 0,
            {
              name: 'right-panel-tabbar-is-compact-and-scrollable',
              message: '右侧 Tab 栏应为 44px、无下边线、折叠按钮位于栏内，并支持溢出横向滚动。',
              data: {
                launcher: result.launcher,
                tabCount: result.tabCount,
                chromeLayout: result.chromeLayout
              }
            }
          )
          await runtime.assertThat(
            result.browserMenuLayout.viewportBeforeMenu !== null &&
              result.browserMenuLayout.viewportDuringMenu !== null &&
              result.browserMenuLayout.viewportAfterMenu !== null &&
              result.browserMenuLayout.zoomBeforeMenu === 100 &&
              result.browserMenuLayout.zoomDuringMenu === 100 &&
              result.browserMenuLayout.zoomAfterMenu === 100 &&
              result.browserMenuLayout.nativeChildCountBeforeMenu > 0 &&
              result.browserMenuLayout.nativeChildCountDuringMenu ===
                result.browserMenuLayout.nativeChildCountBeforeMenu &&
              result.browserMenuLayout.menuStayedOpenAfterZoom &&
              result.browserMenuLayout.zoomControlBoxes.every((box) => box !== null) &&
              new Set(
                result.browserMenuLayout.zoomControlBoxes.map((box) => Math.round(box?.y || 0))
              ).size === 1 &&
              Math.abs(
                result.browserMenuLayout.viewportBeforeMenu.width -
                  result.browserMenuLayout.viewportDuringMenu.width
              ) < 1 &&
              Math.abs(
                result.browserMenuLayout.viewportBeforeMenu.height -
                  result.browserMenuLayout.viewportDuringMenu.height
              ) < 1 &&
              Math.abs(
                result.browserMenuLayout.viewportBeforeMenu.width -
                  result.browserMenuLayout.viewportAfterMenu.width
              ) < 1 &&
              Math.abs(
                result.browserMenuLayout.viewportBeforeMenu.height -
                  result.browserMenuLayout.viewportAfterMenu.height
              ) < 1 &&
              !result.browserGoButtonVisible &&
              !result.hoverOverflow.horizontal &&
              !result.hoverOverflow.vertical &&
              result.restoreButtonRightOffset >= 0 &&
              result.restoreButtonRightOffset < 200,
            {
              name: 'browser-menu-and-panel-toggle-remain-operable',
              message:
                '浏览器原生菜单不得改变 viewport 或 zoom，浏览器侧栏折叠完成后应卸载 shell，恢复按钮应贴近右边缘。',
              data: {
                browserMenuLayout: result.browserMenuLayout,
                restoreButtonRightOffset: result.restoreButtonRightOffset,
                browserGoButtonVisible: result.browserGoButtonVisible,
                hoverOverflow: result.hoverOverflow,
                shellPresentDuringExit: result.shellPresentDuringExit
              }
            }
          )
        }
      })
    },
    WORKBENCH_E2E_TIMEOUT_MS * 3
  )
})
