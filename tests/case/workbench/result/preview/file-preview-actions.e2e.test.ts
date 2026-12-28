import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import ffmpeg from 'ffmpeg-static'
import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import type { Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { runE2ECase, type E2ETestRuntime } from '../../../../harness/e2e/run-e2e-case'
import {
  clickExcelCell,
  copyExcelCell,
  getExcelGridCanvas,
  verifyExcelCellReadOnly
} from '../../../../harness/e2e/excel'
import {
  DEFAULT_WORKSHEET_COLUMN_TITLE_HEIGHT,
  DEFAULT_WORKSHEET_COLUMN_WIDTH,
  DEFAULT_WORKSHEET_ROW_HEIGHT,
  DEFAULT_WORKSHEET_ROW_TITLE_WIDTH
} from '@univerjs/core'
import {
  WORKBENCH_RESULT_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  createTemporaryWorkbenchWorkspace,
  getWorkbenchLocator,
  getWorkbenchPrefixLocator,
  navigateToWorkbench,
  openWorkbenchWorkspaceFile,
  waitForPdfPreviewPage,
  prepareWorkbenchWorkspaceThroughUi,
  createPartnerThroughWorkbenchUi,
  openWorkbenchResourceTab,
  setWorkbenchInput,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'
import { isWpsOpenWithApplication } from '../../../../../src/renderer/src/components/workbench/wpsOpenWithHint'

import { WPS_INTEGRATION_MANUAL_URL } from '../../../../../src/shared/constants'

const CASE_ID = 'file-preview-actions'
const textFileName =
  '视频创作工作台-多平台发布素材准备与剪辑校对-字幕时间轴与画面标注-完整版本变更记录-v12.txt'

const setupPreviewWorkspace = async (
  page: Page
): Promise<{
  workspaceName: string
  rootPath: string
  workbookBytes: Buffer
}> => {
  const workspace = await createTemporaryWorkbenchWorkspace(CASE_ID)
  await fs.rename(
    path.join(workspace.rootPath, 'human-input.txt'),
    path.join(workspace.rootPath, textFileName)
  )
  const workbook = new ExcelJS.Workbook()
  const data = workbook.addWorksheet('Data')
  data.getCell('A1').value = 'excel normal preview fixture'
  data.getCell('B1').value = 10
  data.getCell('B2').value = 20
  data.getCell('C1').value = { formula: 'AVERAGE(B1:B2)' }
  data.getCell('C2').value = { formula: 'SUM(B1:B2)', result: 999 }
  data.getCell('C3').value = { formula: 'B1-10', result: 99 }
  data.getCell('C4').value = { formula: 'Notes!B1+B1' }
  for (let row = 5; row <= 80; row++) data.getCell(`C${row}`).value = `引用行 ${row}`
  const notes = workbook.addWorksheet('Notes')
  notes.getCell('A1').value = 'excel secondary sheet'
  notes.getCell('B1').value = 5
  const workbookBytes = Buffer.from(await workbook.xlsx.writeBuffer())
  await Promise.all(
    ['xlsx', 'xlsm', 'xltx', 'xltm'].map(async (extension) => {
      await fs.writeFile(
        path.join(workspace.rootPath, `normal-preview.${extension}`),
        workbookBytes
      )
    })
  )
  const workspaceName = `Workbench ${CASE_ID}`
  await prepareWorkbenchWorkspaceThroughUi(page, {
    rootPath: workspace.rootPath
  })
  await createPartnerThroughWorkbenchUi(page, workspaceName)
  await navigateToWorkbench(page)
  return {
    workspaceName,
    rootPath: workspace.rootPath,
    workbookBytes
  }
}

const waitForMarkdownPreview = async (page: Page): Promise<boolean> => {
  const viewer = getWorkbenchLocator(page, workbenchSelectors.markdownEditor)
  await viewer.waitFor({ state: 'visible', timeout: 30_000 })
  const rendered = await page
    .waitForFunction(
      (testId) => {
        const element = document.querySelector(`[data-testid="${testId}"]`)
        return Boolean(element?.textContent?.includes('Workbench Preview Fixture'))
      },
      workbenchSelectors.markdownEditor,
      { timeout: 30_000 }
    )
    .then(() => true)
    .catch(() => false)
  if (!rendered) return false
  const text = (await viewer.textContent()) || ''
  return (
    text.includes('Workbench Preview Fixture') &&
    text.includes('Markdown table') &&
    text.includes('previewRenderer')
  )
}

const waitForPlainTextPreview = async (page: Page): Promise<boolean> => {
  const viewer = getWorkbenchLocator(page, workbenchSelectors.plainTextEditor)
  await viewer.waitFor({ state: 'visible', timeout: 30_000 })
  const text = await viewer.inputValue().catch(() => '')
  return text.includes('Hello from human fixture.') && text.includes('workspace read validation')
}

const waitForExcelPreview = async (page: Page, fileName: string): Promise<boolean> => {
  const viewer = getWorkbenchLocator(page, workbenchSelectors.excelViewer)
  await viewer.waitFor({ state: 'visible', timeout: 30_000 })
  await page.waitForFunction(
    ({ testId, fileName }) => {
      const element = document.querySelector(`[data-testid="${testId}"]`)
      return (
        element?.getAttribute('data-excel-ready') === 'true' &&
        element.getAttribute('data-excel-file-name') === fileName
      )
    },
    { testId: workbenchSelectors.excelViewer, fileName },
    { timeout: 30_000 }
  )
  return (await viewer.locator('canvas').count()) > 0
}

const verifyEditableExcelPreview = async (
  runtime: E2ETestRuntime,
  filePath: string
): Promise<boolean> => {
  const { page } = runtime
  const viewer = getWorkbenchLocator(page, workbenchSelectors.excelViewer)
  const readManualValue = async () => {
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load((await fs.readFile(filePath)) as never)
    return workbook.getWorksheet('Data')!.getCell('B1').value
  }
  const originalValue = await readManualValue()
  await copyExcelCell(runtime, 'B1')
  await page.keyboard.type('45')
  await page.keyboard.press('Enter')
  await expect.poll(readManualValue, { timeout: 15_000 }).toBe(45)
  await page.keyboard.press('ControlOrMeta+z')
  await expect.poll(readManualValue, { timeout: 10_000 }).toEqual(originalValue)
  const box = await viewer.boundingBox()
  if (!box) return false
  const notesTab = viewer.getByText('Notes', { exact: true }).last()
  await notesTab.click()
  const sheetSwitchWorks = await notesTab.isVisible().catch(() => false)
  await viewer.getByText('Data', { exact: true }).last().click()
  await page.mouse.move(box.x + 95, box.y + 24)
  await page.mouse.down()
  await page.mouse.move(box.x + 135, box.y + 24, { steps: 5 })
  await page.mouse.up()
  const previewStillReady = await viewer.evaluate(
    (element) => element.getAttribute('data-excel-ready') === 'true'
  )
  const canvasStillVisible = (await viewer.locator('canvas').count()) > 0
  return sheetSwitchWorks && previewStillReady && canvasStillVisible
}

const verifyExcelSelectionReference = async (runtime: E2ETestRuntime): Promise<void> => {
  const { page } = runtime
  const canvas = getExcelGridCanvas(page)
  const box = await canvas.boundingBox()
  if (!box) throw new Error('Excel 表格主画布不可见')
  const x = box.x + DEFAULT_WORKSHEET_ROW_TITLE_WIDTH + 2.5 * DEFAULT_WORKSHEET_COLUMN_WIDTH
  const cellY = (row: number) =>
    box.y + DEFAULT_WORKSHEET_COLUMN_TITLE_HEIGHT + (row - 0.5) * DEFAULT_WORKSHEET_ROW_HEIGHT
  await page.mouse.move(x, cellY(17))
  await page.mouse.down()
  await page.mouse.move(x, cellY(20), { steps: 12 })
  await page.mouse.up()
  const popup = page.getByTestId('excel-selection-popup')
  await page.getByTestId('excel-selection-ai-reference').waitFor({ state: 'visible' })
  const popupBox = await popup.boundingBox()
  await runtime.assertThat(
    !!popupBox &&
      popupBox.x >= box.x &&
      popupBox.x + popupBox.width <= box.x + box.width &&
      popupBox.y >= box.y &&
      popupBox.y + popupBox.height <= box.y + box.height,
    {
      name: 'excel-selection-visible-action',
      message: '真实鼠标拖选 C17:C20 后，AI 引用入口在表格预览内可见。',
      data: { canvas: box, popup: popupBox }
    }
  )
  await runtime.captureScreenshot({
    name: 'excel-selection-action',
    message: '多行选区 AI 引用入口'
  })
  await page.getByTestId('excel-selection-ai-reference').click()
  await page.getByTestId('excel-selection-thought').fill('解释这四行，不修改文件。')
  await page.getByTestId('excel-selection-save').click()
  await popup.waitFor({ state: 'detached' })
  const tokens = getWorkbenchLocator(page, workbenchSelectors.input).locator(
    '[data-role="document-selection-token"]'
  )
  await tokens.last().waitFor({ state: 'visible' })
  const title = (await tokens.last().getAttribute('title')) || ''
  await runtime.assertThat(
    (await tokens.count()) === 1 &&
      title.includes('位置：Data!C17:C20') &&
      [17, 18, 19, 20].every((row) => title.includes(`引用行 ${row}`)),
    {
      name: 'excel-selection-composer-reference',
      message: '确认想法后，Composer 保留准确范围和四行内容快照。',
      data: { title }
    }
  )
  await page.mouse.move(x, cellY(10))
  await page.mouse.wheel(0, 900)
  await page.waitForTimeout(200)
  await tokens.last().click()
  // Returning to a reference scrolls its starting row and column to the viewport origin.
  await canvas.click({
    position: {
      x: DEFAULT_WORKSHEET_ROW_TITLE_WIDTH + DEFAULT_WORKSHEET_COLUMN_WIDTH / 2,
      y: DEFAULT_WORKSHEET_COLUMN_TITLE_HEIGHT + DEFAULT_WORKSHEET_ROW_HEIGHT / 2
    }
  })
  await page.getByTestId('excel-selection-thought').waitFor({ state: 'visible' })
  await runtime.captureScreenshot({
    name: 'excel-selection-return',
    message: '滚动后从 Composer 回跳编辑引用'
  })
  await popup.getByRole('button', { name: '删除引用' }).click()
  await tokens.waitFor({ state: 'detached' })
  const viewer = getWorkbenchLocator(page, workbenchSelectors.excelViewer)
  await viewer.getByText('Notes', { exact: true }).last().click()
  await clickExcelCell(page, 'B1')
  await page.getByTestId('excel-selection-ai-reference').waitFor({ state: 'visible' })
  await page.getByTestId('excel-selection-ai-reference').click()
  await page.getByTestId('excel-selection-thought').fill('解释 Notes 单元格。')
  await page.getByTestId('excel-selection-save').click()
  await tokens.last().waitFor({ state: 'visible' })
  const notesTitle = (await tokens.last().getAttribute('title')) || ''
  await runtime.assertThat(notesTitle.includes('位置：Notes!B1'), {
    name: 'excel-selection-sheet-switch',
    message: '切 Sheet 后单格引用入口仍可用，引用记录属于当前工作表。',
    data: { title: notesTitle }
  })
  await tokens.last().click()
  await canvas.click({
    position: {
      x: DEFAULT_WORKSHEET_ROW_TITLE_WIDTH + DEFAULT_WORKSHEET_COLUMN_WIDTH / 2,
      y: DEFAULT_WORKSHEET_COLUMN_TITLE_HEIGHT + DEFAULT_WORKSHEET_ROW_HEIGHT / 2
    }
  })
  await popup.getByRole('button', { name: '删除引用' }).click()
  await tokens.waitFor({ state: 'detached' })
  await viewer.getByText('Data', { exact: true }).last().click()
}

const verifyDocxPreviewStaysMountedWhileTyping = async (page: Page): Promise<boolean> => {
  await page.evaluate((testId) => {
    const target = window as unknown as {
      __workbenchDocxViewerRemoved?: boolean
      __workbenchDocxViewerObserver?: MutationObserver
    }
    target.__workbenchDocxViewerRemoved = false
    target.__workbenchDocxViewerObserver?.disconnect()
    target.__workbenchDocxViewerObserver = new MutationObserver(() => {
      if (!document.querySelector(`[data-testid="${testId}"]`)) {
        target.__workbenchDocxViewerRemoved = true
      }
    })
    target.__workbenchDocxViewerObserver.observe(document.body, {
      childList: true,
      subtree: true
    })
  }, workbenchSelectors.docxViewer)

  await getWorkbenchLocator(page, workbenchSelectors.input).click()
  await page.keyboard.type(' preview stability', { delay: 20 })
  await page.waitForTimeout(500)

  const viewerWasRemoved = await page.evaluate(() => {
    const target = window as unknown as {
      __workbenchDocxViewerRemoved?: boolean
      __workbenchDocxViewerObserver?: MutationObserver
    }
    target.__workbenchDocxViewerObserver?.disconnect()
    return Boolean(target.__workbenchDocxViewerRemoved)
  })
  const viewerStillVisible = await getWorkbenchLocator(page, workbenchSelectors.docxViewer)
    .isVisible()
    .catch(() => false)
  await setWorkbenchInput(page, '')
  return !viewerWasRemoved && viewerStillVisible
}

const readWpsHintVisible = async (page: Page): Promise<boolean> =>
  getWorkbenchLocator(page, workbenchSelectors.wpsOpenWithHint)
    .isVisible()
    .catch(() => false)

const readOpenWithHasWps = async (page: Page): Promise<boolean> => {
  await page.getByRole('button', { name: '选择打开应用' }).last().click()
  const items = getWorkbenchPrefixLocator(page, workbenchSelectors.openWithApplicationPrefix)
  await items.first().waitFor({ state: 'visible', timeout: 15_000 })
  const labels = await items.allTextContents()
  await page.keyboard.press('Escape')
  return labels.some((label) => isWpsOpenWithApplication({ name: label }))
}

const verifyInteractivePreviews = async (
  runtime: E2ETestRuntime,
  rootPath: string
): Promise<void> => {
  const { page } = runtime
  await fs.writeFile(
    path.join(rootPath, 'interactive-report.html'),
    '<!doctype html><html><head><link rel="stylesheet" href="report.css"></head><body><button id="load" disabled>读取报表数据</button><form id="report-form"><button id="submit" type="submit">提交筛选</button></form><p id="result">等待操作</p><p id="storage">存储未使用</p><script src="report.js"></script></body></html>'
  )
  await fs.writeFile(path.join(rootPath, 'report.css'), '#result { color: rgb(11, 107, 203); }')
  await fs.writeFile(path.join(rootPath, 'report.json'), JSON.stringify({ value: 42 }))
  await fs.writeFile(
    path.join(rootPath, 'report.js'),
    'document.querySelector("#load").addEventListener("click", async () => { const result = await (await fetch("report.json")).json(); document.querySelector("#result").textContent = "报表值 " + result.value; }); document.querySelector("#load").disabled = false; document.querySelector("#report-form").addEventListener("submit", (event) => { event.preventDefault(); let stored = "已写入"; try { localStorage.setItem("report-filter", "42"); } catch { stored = "不可用"; } document.querySelector("#storage").textContent = stored; document.querySelector("#result").textContent = "表单提交 42"; });'
  )
  if (!ffmpeg) throw new Error('FFmpeg is unavailable')
  const execute = promisify(execFile)
  for (const [name, codec, container] of [
    ['native-video.mp4', 'libx264', 'mp4'],
    ['hevc-video.mkv', 'libx265', 'matroska']
  ]) {
    await execute(ffmpeg, [
      '-nostdin',
      '-y',
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc2=size=${codec === 'libx264' ? '3840x2160' : '320x180'}:rate=12:duration=2`,
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:duration=2',
      '-c:v',
      codec,
      ...(codec === 'libx265' ? ['-x265-params', 'pools=1:frame-threads=1'] : []),
      '-preset',
      'ultrafast',
      '-threads',
      '1',
      '-c:a',
      'aac',
      '-f',
      container,
      path.join(rootPath, name)
    ])
  }
  const open = async (name: string): Promise<void> => {
    await openWorkbenchWorkspaceFile(runtime, name)
    if (await page.getByPlaceholder('筛选文件…').isVisible())
      await getWorkbenchLocator(page, workbenchSelectors.workspaceExplorerToggle).click()
  }
  await open('interactive-report.html')
  const report = page.frameLocator('[data-testid="workbench-html-preview"]')
  // The initial about:blank iframe can be complete before report.js binds its handlers.
  await page.bringToFront()
  await expect
    .poll(() => report.locator('#load:enabled').count(), { timeout: 10000 })
    .toBe(1)
  await expect
    .poll(() => report.locator('body').evaluate(() => document.readyState))
    .toBe('complete')
  await report.getByRole('button', { name: '读取报表数据' }).click()
  await report.getByText('报表值 42', { exact: true }).waitFor()
  await report.getByRole('button', { name: '提交筛选' }).click()
  await report.getByText('表单提交 42', { exact: true }).waitFor()
  const formAndStorage = await report.locator('body').evaluate(() => ({
    storageText: document.querySelector('#storage')?.textContent ?? null,
    stored: (() => {
      try {
        return localStorage.getItem('report-filter')
      } catch {
        return null
      }
    })()
  }))
  await runtime.assertThat(
    formAndStorage.storageText === '已写入' && formAndStorage.stored === '42',
    {
      name: 'interactive-html-preview-form-storage',
      message: '页内表单提交由页面脚本接管，页面自有源的本地存储可读写。',
      data: formAndStorage
    }
  )
  const isolation = await report.locator('body').evaluate(() => {
    let parentAccessible = false
    try {
      parentAccessible = Boolean(window.parent.document.body)
    } catch {
      /* expected sandbox boundary */
    }
    return {
      apiAvailable: 'api' in window,
      parentAccessible,
      color: getComputedStyle(document.querySelector('#result')!).color
    }
  })
  await runtime.assertThat(
    !isolation.apiAvailable &&
      !isolation.parentAccessible &&
      isolation.color === 'rgb(11, 107, 203)',
    {
      name: 'interactive-html-preview',
      message: '真实 HTML 的相对脚本、样式和 JSON 可运行，桌面与父页面保持隔离。',
      data: isolation
    }
  )
  // AC3 核对外部写回刷新、标签切换释放。文件损坏分支另验。
  const reportPath = path.join(rootPath, 'interactive-report.html')
  await fs.appendFile(reportPath, '<p id="updated">已更新的报表</p>')
  await report.locator('#updated').waitFor({ timeout: 15_000 })
  const oldReport = await page.getByTestId('workbench-html-preview').elementHandle()
  if (!oldReport) throw new Error('报表容器不可见')
  const oldFrame = await oldReport.contentFrame()
  if (!oldFrame) throw new Error('更新后没有报表框架')
  for (const name of ['native-video.mp4', 'hevc-video.mkv']) {
    await open(name)
    await expect.poll(() => oldFrame.isDetached()).toBe(true)
    const preview = page.getByTestId('workbench-video-preview')
    await preview.locator('[data-video-state="ready"]').waitFor({ timeout: 90000 })
    await preview.getByRole('button', { name: '播放', exact: true }).last().click()
    await page.waitForFunction(() => {
      const video = document.querySelector<HTMLVideoElement>(
        '[data-testid="workbench-video-preview"] video'
      )
      return Boolean(video && video.currentTime > 0.2 && !video.paused)
    })
    await preview.locator('video').hover()
    await preview.getByRole('button', { name: '暂停', exact: true }).last().click()
    const playable = await preview.locator('video').evaluate((element: HTMLVideoElement) => ({
      duration: element.duration,
      width: element.videoWidth,
      height: element.videoHeight,
      paused: element.paused
    }))
    const native = name === 'native-video.mp4'
    await runtime.assertThat(
      playable.duration > 1 && playable.width === (native ? 3840 : 320) && playable.paused,
      {
        name: native ? 'native-video-playback' : 'converted-video-playback',
        message: '真实视频可起播、推进时间并暂停。',
        data: playable
      }
    )
    const scale = await preview.locator('video').evaluate((video: HTMLVideoElement) => {
      const bounds = video.getBoundingClientRect()
      return (
        Math.min(bounds.width / video.videoWidth, bounds.height / video.videoHeight) *
        devicePixelRatio
      )
    })
    const canvas = preview.locator('canvas.nc-video-downscale')
    if (scale <= 0.5) {
      await canvas.waitFor({ state: 'visible' })
      const scaled = await canvas.evaluate((element: HTMLCanvasElement) => ({
        width: element.width,
        height: element.height,
        quality: element.getContext('2d')?.imageSmoothingQuality,
        hitTest: getComputedStyle(element).pointerEvents
      }))
      expect(scaled).toEqual({
        width: Math.round(playable.width * scale),
        height: Math.round(playable.height * scale),
        quality: 'high',
        hitTest: 'none'
      })
    } else {
      await canvas.waitFor({ state: 'hidden' })
    }
    await runtime.captureScreenshot({
      name: native ? 'native-video-player' : 'converted-video-player',
      message: '现成视频播放器与文件 Tab 类型图标'
    })
    if (native && process.platform === 'win32') {
      const current = await page.evaluate(
        async (filePath) => {
          const list = await window.api.listOpenWithApplications({ filePath })
          return list.applications.find((item) => item.isDefault)
        },
        path.join(rootPath, name)
      )
      if (current) {
        const button = page.getByTestId(workbenchSelectors.openWithButton)
        await expect.poll(() => button.getAttribute('aria-label')).toBe(`使用 ${current.name} 打开`)
        if (current.iconDataUrl)
          expect(await button.locator('img').getAttribute('src')).toBe(current.iconDataUrl)
        await page.getByRole('button', { name: '选择打开应用' }).last().click()
        const first = getWorkbenchPrefixLocator(
          page,
          workbenchSelectors.openWithApplicationPrefix
        ).first()
        await first.getByText('默认', { exact: true }).waitFor()
        expect(await first.textContent()).toContain(current.name)
        await runtime.captureScreenshot({
          name: 'video-open-with',
          message: '视频默认应用与主按钮一致'
        })
        await page.keyboard.press('Escape')
      }
    }
  }
  // AC7 核对切换时旧元素停止播放。进程退出与转码资源由运行时检查补验。
  await open('native-video.mp4')
  const player = page.getByTestId('workbench-video-preview')
  await player.locator('[data-video-state="ready"]').waitFor()
  const video = player.locator('video')
  await player.hover({ position: { x: 40, y: 40 } })
  const muted = () => video.evaluate((el: HTMLVideoElement) => el.muted)
  const wasMuted = await muted()
  const mute = player.getByRole('button', { name: /^(静音|取消静音)$/ })
  await mute.click({ timeout: 5000 })
  await expect.poll(muted).toBe(!wasMuted)
  await mute.click({ timeout: 5000 })
  await expect.poll(muted).toBe(wasMuted)
  const previous = await player.locator('video').elementHandle()
  if (!previous) throw new Error('原视频未挂载')
  await player.getByRole('button', { name: '播放', exact: true }).last().click()
  await expect.poll(() => previous.evaluate((el: HTMLVideoElement) => el.paused)).toBe(false)
  await open('hevc-video.mkv')
  await expect
    .poll(() => previous.evaluate((el: HTMLVideoElement) => !el.isConnected && el.paused))
    .toBe(true)
  await page
    .getByTestId('workbench-video-preview')
    .locator('[data-video-state="ready"]')
    .waitFor({ timeout: 15000 })
  const tabs = getWorkbenchPrefixLocator(page, workbenchSelectors.resourceTabPrefix)
  const total = await tabs.count()
  expect(total).toBeGreaterThan(1)
  for (let remaining = total; remaining > 0; remaining--) {
    if (remaining === 2) {
      await getWorkbenchLocator(page, workbenchSelectors.docxViewer).waitFor({
        state: 'visible',
        timeout: 30_000
      })
    }
    if (remaining === 1) {
      await tabs.first().getByRole('button', { name: '关闭 深度学习.pdf' }).waitFor()
      expect(await waitForPdfPreviewPage(page)).toBe(true)
      // Reopening after spreadsheets must retain selectable text across the full document.
      const pages = page.locator('[data-pdf-page]')
      expect(await pages.count()).toBe(11)
      const last = pages
        .last()
        .locator('.textLayer span[role="presentation"]')
        .filter({ hasText: /\S{2}/ })
        .first()
      await last.scrollIntoViewIfNeeded()
      await last.dblclick()
      await expect
        .poll(() => page.evaluate(() => window.getSelection()?.toString().trim().length ?? 0))
        .toBeGreaterThan(0)
      await page.getByTestId('pdf-selection-ai-reference').waitFor({ state: 'visible', timeout: 5000 })
    }
    await tabs
      .last()
      .getByRole('button', { name: /^关闭 / })
      .click()
    await expect.poll(() => tabs.count()).toBe(remaining - 1)
  }
  await getWorkbenchLocator(page, workbenchSelectors.contentPanelShell).waitFor({
    state: 'detached'
  })
  await runtime.assertThat(
    (await getWorkbenchLocator(page, workbenchSelectors.contentPanelShell).count()) === 0,
    {
      name: 'last-file-tab-collapses-panel',
      message: '关闭最后一个文件标签后右侧自动折叠并释放布局宽度。'
    }
  )
}

describe('workbench result e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        // 倍速、全屏、低性能回退、HTTPS 直链、网络失败与退出中断依赖平台补验。
        acceptance: [
          // 核对所在文件夹菜单、静音和恢复。长视频按需读取与全屏另验。
          'WB-PANEL-003-AC1',
          'WB-PANEL-006-AC5',
          'WB-EXCEL-002-AC1',
          'WB-PANEL-003-AC22',
          'WB-PANEL-001-AC1',
          'WB-PANEL-003-AC36',
          'WB-DOCUMENT-REFERENCE-002-AC1',
          'WB-PANEL-003-AC11',
          'WB-PANEL-003-AC15',
          'WB-PANEL-003-AC16',
          'WB-PANEL-005-AC1',
          'WB-PANEL-005-AC2',
          'WB-PANEL-005-AC3',
          'WB-PANEL-005-AC4',
          'WB-PANEL-006-AC1',
          'WB-PANEL-006-AC3',
          'WB-PANEL-006-AC4',
          'WB-PANEL-006-AC7',
          'WB-PANEL-006-AC8',
          'WB-PANEL-006-AC9',
          'WB-PANEL-001-AC3'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['preview'],
        description:
          '从工作区文件列表打开 pdf/docx/md/txt，验证右侧预览、定位文件、系统打开菜单、播放控制和关闭暂停。',
        fixtures: [
          'tests/fixtures/workspace/human-input.txt',
          'tests/fixtures/workspace/workbench-preview.md',
          'tests/fixtures/workspace/学习笔记/深度学习.pdf',
          'tests/fixtures/workspace/学习笔记/深度学习.docx'
        ],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const workspace = await setupPreviewWorkspace(page)
          await openWorkbenchWorkspaceFile(runtime, '学习笔记/深度学习.pdf')
          const pdfPageVisible = await waitForPdfPreviewPage(page)
          const toolbar = page.getByTestId(workbenchSelectors.documentToolbar)
          const pathButton = toolbar.locator('.nc-document-path')
          expect(await pathButton.textContent()).toContain('学习笔记')
          expect(await pathButton.textContent()).toMatch(/深度学习\.pdf$/)
          await toolbar.getByRole('button', { name: '选择打开应用' }).click()
          await page.getByRole('menuitem', { name: '打开所在文件夹' }).last().click()
          const pdfWpsHintVisible = await readWpsHintVisible(page)

          await openWorkbenchWorkspaceFile(runtime, '学习笔记/深度学习.docx')
          const docxViewerVisible = await getWorkbenchLocator(page, workbenchSelectors.docxViewer)
            .waitFor({ state: 'visible', timeout: 30_000 })
            .then(() => true)
            .catch(() => false)
          const docxModeTagCount = await getWorkbenchLocator(
            page,
            workbenchSelectors.documentModeTag
          ).count()
          const docxPreviewStableWhileTyping = await verifyDocxPreviewStaysMountedWhileTyping(page)
          const openButton = toolbar.getByTestId(workbenchSelectors.openWithButton)
          const systemOpenVisible = await openButton.isVisible()
          expect((await openButton.getAttribute('aria-label'))?.trim()).toBeTruthy()
          expect(await openButton.textContent()).toBe('打开')
          const docxOpenWithHasWps = await readOpenWithHasWps(page)
          const docxWpsHintVisible = await readWpsHintVisible(page)
          if (docxWpsHintVisible)
            await getWorkbenchLocator(page, workbenchSelectors.wpsOpenWithHint).click()
          await openWorkbenchWorkspaceFile(runtime, 'workbench-preview.md')
          const markdownPreviewVisible = await waitForMarkdownPreview(page)
          const markdownWpsHintVisible = await readWpsHintVisible(page)

          await openWorkbenchWorkspaceFile(runtime, textFileName)
          const plainTextPreviewVisible = await waitForPlainTextPreview(page)
          expect(await pathButton.innerText()).toMatch(/^视频创作.*….*-v12\.txt$/)
          expect(await pathButton.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
          await pathButton.click()
          const expandedPath = page
            .locator('.ant-popover:visible')
            .getByText(path.join(workspace.rootPath, textFileName), { exact: true })
          await expandedPath.hover({ trial: true })
          expect(await expandedPath.evaluate((el) => getComputedStyle(el).userSelect)).toBe('text')
          await runtime.captureScreenshot({
            name: 'full-file-path',
            message: '保留长文件名两端，展开后可选择完整路径。'
          })
          await pathButton.press('Escape')
          await expandedPath.waitFor({ state: 'hidden' })
          const txtWpsHintVisible = await readWpsHintVisible(page)
          const openWithMenuButton = page.getByRole('button', { name: '选择打开应用' }).last()
          await openWithMenuButton.click()
          const visibleOpenWithMenu = page.locator(
            '.workbench-open-with-menu [role="menu"]:visible'
          )
          const openWithApplicationItems = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.openWithApplicationPrefix
          )
          // The menu can already have focus while still scaled down. Measure it once stable.
          await openWithApplicationItems.first().hover({ trial: true, timeout: 15_000 })
          const openWithApplicationCount = await openWithApplicationItems.count()
          const openWithMenuHasHorizontalOverflow = await visibleOpenWithMenu.evaluate(
            (element) => element.scrollWidth > element.clientWidth
          )
          const defaultApplicationMarkerVisible = await visibleOpenWithMenu
            .getByText('默认', { exact: true })
            .isVisible()
            .catch(() => false)
          const applicationLabelVisible = await openWithApplicationItems
            .first()
            .evaluate((element) => {
              const name = element.querySelector('span')
              const row = element.closest('[role="menuitem"]')
              if (!name || !row) return false
              const range = document.createRange()
              range.selectNodeContents(name)
              const text = range.getBoundingClientRect()
              const bounds = row.getBoundingClientRect()
              return (
                text.width > 15 &&
                text.height > 0 &&
                text.left >= bounds.left &&
                text.left < bounds.right - 15 &&
                text.top >= bounds.top &&
                text.bottom <= bounds.bottom
              )
            })
          const applicationRowsHaveNoButtons =
            (await openWithApplicationItems.getByRole('button').count()) === 0
          const footerEntriesVisible = await visibleOpenWithMenu.evaluate((menu) => {
            const bounds = menu.closest('.open-with-popup')?.getBoundingClientRect()
            if (!bounds) return false
            return ['默认打开应用…', '打开所在文件夹'].every((label) => {
              const row = [...menu.querySelectorAll('[role="menuitem"]')].find(
                (item) => item.textContent?.trim() === label
              )
              if (!row) return false
              const rect = row.getBoundingClientRect()
              const hit = document.elementFromPoint(
                rect.x + rect.width / 2,
                rect.y + rect.height / 2
              )
              return (
                rect.top >= Math.max(0, bounds.top) &&
                rect.bottom <= Math.min(window.innerHeight, bounds.bottom) &&
                rect.left >= Math.max(0, bounds.left) &&
                rect.right <= Math.min(window.innerWidth, bounds.right) &&
                row.contains(hit)
              )
            })
          })
          await runtime.captureScreenshot({
            name: 'open-with-application-list',
            message: '应用列表只显示生效默认，不显示逐行设置按钮'
          })
          await visibleOpenWithMenu.getByText('默认打开应用…', { exact: true }).click()
          const backToApplications = page.getByRole('button', { name: '返回打开应用列表' })
          await backToApplications.waitFor({ state: 'visible' })
          const settingsHaveNoScopeCaption = !(
            await page.locator('.open-with-popup').innerText()
          ).includes('仅在馆长内生效')
          await runtime.captureScreenshot({
            name: 'open-with-default-settings',
            message: '默认应用选择与打开操作分开，设置页可返回'
          })
          await backToApplications.click()
          await visibleOpenWithMenu.getByText('默认打开应用…', { exact: true }).click()
          await openWithApplicationItems.first().click()
          await backToApplications.waitFor({ state: 'hidden' })
          const preferredAfterSelection = await page.evaluate(
            async (filePath) => {
              const result = await window.api.listOpenWithApplications({ filePath })
              return result.success ? (result.preferredApplicationId ?? null) : null
            },
            path.join(workspace.rootPath, textFileName)
          )
          await visibleOpenWithMenu.getByText('默认打开应用…', { exact: true }).click()
          await visibleOpenWithMenu.getByText('使用系统设置', { exact: true }).click()
          await backToApplications.waitFor({ state: 'hidden' })
          const preferenceCleared = await page.evaluate(
            async (filePath) => {
              const result = await window.api.listOpenWithApplications({ filePath })
              return result.success && !result.preferredApplicationId
            },
            path.join(workspace.rootPath, textFileName)
          )
          await page.keyboard.press('Escape')
          const resourceTabs = getWorkbenchPrefixLocator(page, workbenchSelectors.resourceTabPrefix)
          await resourceTabs.filter({ hasText: 'workbench-preview.md' }).first().click()
          const reopenedMarkdownVisible = await waitForMarkdownPreview(page)
          await openWorkbenchResourceTab(runtime, 'file')
          const fileLauncherVisible = await page
            .getByText('从右侧工作区文件列表中选择')
            .waitFor({ state: 'visible', timeout: 10_000 })
            .then(() => true)
            .catch(() => false)
          const workspaceFileFilterVisible = await page
            .getByPlaceholder('筛选文件…')
            .isVisible()
            .catch(() => false)
          const excelPreviewResults: boolean[] = []
          let excelPreviewEditable = false
          const macroPreviewReadOnlyResults: boolean[] = []
          let previewPreservedBytes = false
          let xlsxOpenWithHasWps = false
          let xlsxWpsHintVisible = false
          let xlsmWpsHintVisible = false
          const calculatedValues: string[] = []
          const workspaceFileFilter = page.getByPlaceholder('筛选文件…')
          for (const extension of ['xlsx', 'xlsm', 'xltx', 'xltm']) {
            const fileName = `normal-preview.${extension}`
            if (!(await workspaceFileFilter.isVisible().catch(() => false))) {
              await getWorkbenchLocator(page, workbenchSelectors.workspaceExplorerToggle).click()
              await workspaceFileFilter.waitFor({ state: 'visible', timeout: 10_000 })
            }
            const root = page.getByTitle(workspace.rootPath, { exact: true })
            if ((await root.getAttribute('aria-expanded')) === 'false') await root.click()
            await workspaceFileFilter.fill(fileName)
            await page.getByTitle(fileName, { exact: true }).click()
            excelPreviewResults.push(await waitForExcelPreview(page, fileName))
            if (extension === 'xltx') {
              const parent = await pathButton.locator('.nc-path-prefix').last().innerText()
              expect(parent).toContain(path.basename(workspace.rootPath).slice(0, 6))
              expect(await pathButton.innerText()).toContain(fileName)
              if (parent.includes('…')) {
                const unused = await pathButton.evaluate((el) => {
                  const range = document.createRange()
                  range.selectNodeContents(el)
                  return el.getBoundingClientRect().right - range.getBoundingClientRect().right
                })
                expect(unused).toBeLessThan(20)
              }
              await runtime.captureScreenshot({
                name: 'file-toolbar-long-parent',
                message: '剩余空间展示长目录名，完整保留表格文件名。'
              })
            }
            await getWorkbenchLocator(page, workbenchSelectors.workspaceExplorerToggle).click()
            await workspaceFileFilter.waitFor({ state: 'hidden' })
            if (extension === 'xlsx') {
              for (const address of ['C1', 'C2', 'C3', 'C4'])
                calculatedValues.push(await copyExcelCell(runtime, address))
              const filePath = path.join(workspace.rootPath, fileName)
              previewPreservedBytes = (await fs.readFile(filePath)).equals(workspace.workbookBytes)
              excelPreviewEditable = await verifyEditableExcelPreview(runtime, filePath)
              await verifyExcelSelectionReference(runtime)
              xlsxOpenWithHasWps = await readOpenWithHasWps(page)
              xlsxWpsHintVisible = await readWpsHintVisible(page)
            }
            if (extension !== 'xlsx') {
              const filePath = path.join(workspace.rootPath, fileName)
              const before = await fs.readFile(filePath)
              const readOnly = await verifyExcelCellReadOnly(runtime, 'B1')
              macroPreviewReadOnlyResults.push(
                readOnly && (await fs.readFile(filePath)).equals(before)
              )
            }
            if (extension === 'xlsm') xlsmWpsHintVisible = await readWpsHintVisible(page)
          }
          const resourceTabCount = await resourceTabs.count()
          const launcherTabCount = await resourceTabs.filter({ hasText: '打开文件' }).count()
          const signals = await runtime.collectSignals()

          return {
            rootPath: workspace.rootPath,
            pdfPageVisible,
            pdfWpsHintVisible,
            docxOpenWithHasWps,
            docxWpsHintVisible,
            markdownWpsHintVisible,
            txtWpsHintVisible,
            xlsxOpenWithHasWps,
            xlsxWpsHintVisible,
            xlsmWpsHintVisible,
            docxViewerVisible,
            docxModeTagCount,
            docxPreviewStableWhileTyping,
            wpsManualOpened: signals.ipcInvokeEntries.some(
              (entry) =>
                entry.name === 'openExternal' && entry.payload === WPS_INTEGRATION_MANUAL_URL
            ),
            systemOpenVisible,
            openWithApplicationCount,
            openWithMenuHasHorizontalOverflow,
            defaultApplicationMarkerVisible,
            applicationRowsHaveNoButtons,
            applicationLabelVisible,
            footerEntriesVisible,
            settingsHaveNoScopeCaption,
            preferredAfterSelection,
            preferenceCleared,
            defaultSettingsOpenedFiles: signals.ipcInvokeEntries.filter(
              (entry) => entry.name === 'openFileWithApplication'
            ).length,
            markdownPreviewVisible,
            plainTextPreviewVisible,
            excelPreviewResults,
            excelPreviewEditable,
            macroPreviewReadOnlyResults,
            calculatedValues,
            previewPreservedBytes,
            reopenedMarkdownVisible,
            fileLauncherVisible,
            workspaceFileFilterVisible,
            resourceTabCount,
            launcherTabCount,
            openWithQueryCalls: signals.ipcInvokeEntries.filter(
              (entry) => entry.name === 'listOpenWithApplications'
            ).length,
            revealPathCalls: signals.ipcInvokeEntries.filter((entry) => entry.name === 'revealPath')
              .length
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.pdfPageVisible &&
              result.docxViewerVisible &&
              result.docxModeTagCount === 0 &&
              result.docxPreviewStableWhileTyping &&
              result.systemOpenVisible &&
              result.openWithApplicationCount >= 1 &&
              !result.openWithMenuHasHorizontalOverflow &&
              result.defaultApplicationMarkerVisible &&
              result.applicationRowsHaveNoButtons &&
              result.applicationLabelVisible &&
              result.footerEntriesVisible &&
              result.settingsHaveNoScopeCaption &&
              Boolean(result.preferredAfterSelection) &&
              result.preferenceCleared &&
              result.defaultSettingsOpenedFiles === 0 &&
              result.openWithQueryCalls >= 1 &&
              result.markdownPreviewVisible &&
              result.plainTextPreviewVisible &&
              result.excelPreviewResults.length === 4 &&
              result.excelPreviewResults.every(Boolean) &&
              result.excelPreviewEditable &&
              result.macroPreviewReadOnlyResults.length === 3 &&
              result.macroPreviewReadOnlyResults.every(Boolean) &&
              result.reopenedMarkdownVisible &&
              result.fileLauncherVisible &&
              result.workspaceFileFilterVisible &&
              result.resourceTabCount === 8 &&
              result.launcherTabCount === 0 &&
              result.revealPathCalls >= 1 &&
              !result.pdfWpsHintVisible &&
              result.docxWpsHintVisible === result.docxOpenWithHasWps &&
              (!result.docxWpsHintVisible || result.wpsManualOpened) &&
              !result.markdownWpsHintVisible &&
              !result.txtWpsHintVisible &&
              result.xlsxWpsHintVisible === result.xlsxOpenWithHasWps &&
              !result.xlsmWpsHintVisible,
            {
              name: 'workbench-file-preview-actions-real',
              message:
                '右侧普通文件预览应能打开真实 pdf/docx/md/txt/xlsx/xlsm/xltx/xltm，并通过系统关联应用查询提供打开方式下拉和默认标记；docx/xlsx 在打开方式含 WPS 时显示授权问号，其它格式不显示；文件从工作区文件列表打开；从“打开文件”选择器选中文件后选择器 Tab 被文件 Tab 原位替换，不残留。',
              data: result
            }
          )
          await runtime.assertThat(
            result.calculatedValues.every((value) => value.length > 0) &&
              result.calculatedValues.map(Number).join(',') === '15,30,0,15' &&
              result.previewPreservedBytes,
            {
              name: 'excel-preview-forced-formulas',
              message:
                '真实网格显示无缓存、过期缓存、零值和跨 Sheet 公式的重算结果，未编辑时打开和复制预览不写回源文件。',
              data: {
                values: result.calculatedValues,
                preservedBytes: result.previewPreservedBytes
              }
            }
          )
          await verifyInteractivePreviews(runtime, result.rootPath)
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_RESULT_E2E_TIMEOUT_MS
  )
})
