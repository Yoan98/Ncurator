import type { E2ETestRuntime } from './run-e2e-case'
import type { Locator, Page } from 'playwright'
import { getWorkbenchLocator, workbenchSelectors } from './workbench'
import {
  DEFAULT_WORKSHEET_COLUMN_TITLE_HEIGHT,
  DEFAULT_WORKSHEET_COLUMN_WIDTH,
  DEFAULT_WORKSHEET_ROW_HEIGHT,
  DEFAULT_WORKSHEET_ROW_TITLE_WIDTH,
  type IWorksheetData
} from '@univerjs/core'

export const readChangedSheets = async (viewer: Locator): Promise<string[]> => {
  const raw = await viewer.getAttribute('data-excel-changed-sheets')
  if (!raw) return []
  const parsed: unknown = JSON.parse(raw)
  if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
    throw Error('工作表变更清单格式不正确')
  }
  return parsed
}

export const sheetTabHasChangeDot = (viewer: Locator, sheetName: string) =>
  viewer.evaluate((root, name) => {
    const tab = Array.from(root.querySelectorAll('[data-u-comp="slide-tab-item"]')).find(
      (element) => element.textContent?.trim() === name
    )
    if (!tab) throw Error('未找到工作表标签 ' + name)
    return getComputedStyle(tab, '::after').backgroundColor === 'rgb(34, 160, 107)'
  }, sheetName)

export const getExcelGridCanvas = (page: Page) =>
  getWorkbenchLocator(page, workbenchSelectors.excelViewer).locator(
    'canvas[id^="univer-sheet-main-canvas_"]'
  )

export const clickExcelCell = async (
  page: Page,
  address: string,
  layout?: Partial<Pick<IWorksheetData, 'columnData' | 'rowData'>>
): Promise<void> => {
  const match = address.match(/^([A-Z]+)(\d+)$/)
  if (!match) throw new Error(`Invalid Excel address: ${address}`)
  const column = [...match[1]].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0)
  const row = Number(match[2])
  let x = DEFAULT_WORKSHEET_ROW_TITLE_WIDTH,
    y = DEFAULT_WORKSHEET_COLUMN_TITLE_HEIGHT
  for (let col = 0; col < column; col++) {
    const width = layout?.columnData?.[col]?.w ?? DEFAULT_WORKSHEET_COLUMN_WIDTH
    x += col === column - 1 ? width / 2 : width
  }
  for (let index = 0; index < row; index++) {
    const height = layout?.rowData?.[index]?.h ?? DEFAULT_WORKSHEET_ROW_HEIGHT
    y += index === row - 1 ? height / 2 : height
  }
  await getExcelGridCanvas(page).click({ position: { x, y } })
}

/** Copy a visible cell from fixtures with default row/column sizes through the real grid. */
export const copyExcelCell = async (runtime: E2ETestRuntime, address: string): Promise<string> => {
  const { page } = runtime
  await page.bringToFront()
  for (let attempt = 0; attempt < 20; attempt++) {
    // Dismiss the reference action before it can cover the next cell being copied.
    if (await page.getByTestId('excel-selection-popup').count())
      await getWorkbenchLocator(page, workbenchSelectors.input).click({ position: { x: 3, y: 3 } })
    // A mounted canvas can precede its first grid paint; retry the actual UI action too.
    const nameBox = getWorkbenchLocator(page, workbenchSelectors.excelViewer).locator(
      '[data-u-comp="defined-name"] input'
    )
    await nameBox.fill(address)
    await nameBox.press('Enter')
    await runtime.electronApp.evaluate(({ clipboard }) => clipboard.clear())
    await page.keyboard.press('ControlOrMeta+c')
    await page.waitForTimeout(100)
    const value = (
      await runtime.electronApp.evaluate(({ clipboard }) => clipboard.readText())
    ).trim()
    if (value) return value
  }
  return ''
}

/** Attempt a real cell edit and compare the visible value before and after. */
export const verifyExcelCellReadOnly = async (
  runtime: E2ETestRuntime,
  address: string
): Promise<boolean> => {
  const original = await copyExcelCell(runtime, address)
  if (!original) return false
  await runtime.page.keyboard.press('F2')
  await runtime.page.keyboard.type(`EXCEL_EDIT_BLOCKED_${Date.now()}`)
  await runtime.page.keyboard.press('Enter')
  await runtime.page.keyboard.press('Escape')
  const after = await copyExcelCell(runtime, address)
  await runtime.assertThat(after === original, {
    name: `excel-readonly-${address}`,
    message: '真实网格拒绝单元格编辑，复制得到的内容保持原值。',
    data: { address, before: original, after }
  })
  return true
}
