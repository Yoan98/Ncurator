import fs from 'node:fs/promises'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import type { Locator, Page } from 'playwright'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_RESULT_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  createTemporaryWorkbenchWorkspace,
  getWorkbenchLocator,
  openWorkbenchResourceTab,
  openWorkbenchWorkspaceFile,
  prepareWorkbenchWorkspaceThroughUi,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'image-preview-zoom-pan'
const FIRST_IMAGE = 'zoom-target.png'
const SECOND_IMAGE = 'zoom-second.png'
const VIEWER_TEST_ID = 'workbench-image-preview'

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let index = 0; index < 256; index += 1) {
    let value = index
    for (let bit = 0; bit < 8; bit += 1) {
      value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
    }
    table[index] = value >>> 0
  }
  return table
})()

const crc32 = (buffer: Buffer): number => {
  let value = 0xffffffff
  for (const byte of buffer) {
    value = CRC_TABLE[(value ^ byte) & 0xff]! ^ (value >>> 8)
  }
  return (value ^ 0xffffffff) >>> 0
}

const pngChunk = (type: string, data: Buffer): Buffer => {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([length, body, checksum])
}

/** 合成一张渐变 PNG，避免依赖外部图像素材；不同 seed 产生不同图案。 */
const createSamplePng = (width: number, height: number, seed: number): Buffer => {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header[8] = 8
  header[9] = 2 // truecolor RGB
  const stride = width * 3 + 1
  const raw = Buffer.alloc(stride * height)
  for (let y = 0; y < height; y += 1) {
    raw[y * stride] = 0
    for (let x = 0; x < width; x += 1) {
      const offset = y * stride + 1 + x * 3
      raw[offset] = (x * 3 + seed * 41) & 0xff
      raw[offset + 1] = (y * 5 + seed * 17) & 0xff
      raw[offset + 2] = ((x + y) * 2 + seed * 83) & 0xff
    }
  }
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', header),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0))
  ])
}

type ViewerSnapshot = {
  scalePercent: number
  scaleLabel: string
  box: { x: number; y: number; width: number; height: number }
}

const fitButton = (viewer: Locator): Locator =>
  viewer.getByRole('button', { name: '适应窗口', exact: true })
const zoomInButton = (viewer: Locator): Locator =>
  viewer.getByRole('button', { name: '放大', exact: true })
const zoomOutButton = (viewer: Locator): Locator =>
  viewer.getByRole('button', { name: '缩小', exact: true })

const readViewer = async (viewer: Locator, image: Locator): Promise<ViewerSnapshot> => {
  const scaleLabel = ((await fitButton(viewer).innerText()) || '').trim()
  const box = await image.boundingBox()
  if (!box) throw new Error('image bounding box unavailable')
  return {
    scaleLabel,
    scalePercent: Number.parseInt(scaleLabel, 10),
    box: { x: box.x, y: box.y, width: box.width, height: box.height }
  }
}

const surfaceCursor = (viewer: Locator): Promise<string> =>
  viewer.evaluate((element) => window.getComputedStyle(element).cursor)

const centerOf = (box: { x: number; y: number; width: number; height: number }) => ({
  x: box.x + box.width / 2,
  y: box.y + box.height / 2
})

const waitForLoadedImage = async (page: Page, alt: string): Promise<void> => {
  await page.waitForFunction(
    ({ testId, alt }) => {
      const image = document.querySelector<HTMLImageElement>(
        `[data-testid="${testId}"] img[alt="${alt}"]`
      )
      return Boolean(image && image.complete && image.naturalWidth > 0)
    },
    { testId: VIEWER_TEST_ID, alt },
    { timeout: 20_000 }
  )
}

describe('workbench result e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: ['WB-PANEL-003-AC38'],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['preview'],
        description:
          '右侧栏图片预览支持以指针为锚点的滚轮缩放、按钮缩放与复位、拖拽平移和切换图片重置，且不改写图片源文件。',
        fixtures: [],
        serviceMode: 'real',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const workspace = await createTemporaryWorkbenchWorkspace(CASE_ID)
          const firstPath = path.join(workspace.rootPath, FIRST_IMAGE)
          const secondPath = path.join(workspace.rootPath, SECOND_IMAGE)
          const firstBytes = createSamplePng(1200, 800, 1)
          const secondBytes = createSamplePng(900, 600, 2)
          await fs.writeFile(firstPath, firstBytes)
          await fs.writeFile(secondPath, secondBytes)

          await prepareWorkbenchWorkspaceThroughUi(page, {
            rootPath: workspace.rootPath,
            prepareFiles: false
          })
          const panelToggle = getWorkbenchLocator(page, workbenchSelectors.contentPanelToggle)
          if ((await panelToggle.getAttribute('aria-label')) === '展开右侧栏') {
            await panelToggle.click()
          }
          await openWorkbenchResourceTab(runtime, 'file')
          await openWorkbenchWorkspaceFile(runtime, FIRST_IMAGE)
          await getWorkbenchLocator(page, workbenchSelectors.workspaceExplorerToggle).click()
          await page.getByPlaceholder('筛选文件…').waitFor({ state: 'hidden' })

          const viewer = page.getByTestId(VIEWER_TEST_ID)
          await viewer.waitFor({ state: 'visible', timeout: 30_000 })
          await waitForLoadedImage(page, FIRST_IMAGE)
          let image = viewer.locator(`img[alt="${FIRST_IMAGE}"]`)
          const initial = await readViewer(viewer, image)
          const initialCursor = await surfaceCursor(viewer)
          const surfaceBox = await viewer.boundingBox()
          if (!surfaceBox) throw new Error('viewer surface box unavailable')

          // 1. 滚轮以指针所在位置为锚点缩放：该像素对应的图片内容在屏幕上保持不动。
          const pointer = {
            x: surfaceBox.x + surfaceBox.width * 0.72,
            y: surfaceBox.y + surfaceBox.height * 0.4
          }
          await page.mouse.move(pointer.x, pointer.y)
          await page.mouse.wheel(0, -120)
          await expect
            .poll(async () => (await readViewer(viewer, image)).scalePercent, { timeout: 5_000 })
            .toBeGreaterThan(initial.scalePercent)
          const zoomedByWheel = await readViewer(viewer, image)
          const ratioBefore = (pointer.x - initial.box.x) / initial.box.width
          const ratioAfter = (pointer.x - zoomedByWheel.box.x) / zoomedByWheel.box.width
          const driftX = Math.abs(ratioAfter - ratioBefore) * zoomedByWheel.box.width
          const verticalRatioBefore = (pointer.y - initial.box.y) / initial.box.height
          const verticalRatioAfter =
            (pointer.y - zoomedByWheel.box.y) / zoomedByWheel.box.height
          const driftY = Math.abs(verticalRatioAfter - verticalRatioBefore) * zoomedByWheel.box.height
          await runtime.captureScreenshot({
            name: 'image-wheel-zoom-pointer-anchor',
            message: '滚轮缩放后指针下的图片内容保持在原位置，工具条显示当前百分比。'
          })

          // 2. 复位按钮回到 100% 并恢复初始位置。
          await fitButton(viewer).click()
          await expect
            .poll(async () => (await readViewer(viewer, image)).scalePercent, { timeout: 5_000 })
            .toBe(100)
          const afterReset = await readViewer(viewer, image)
          const resetRestoresBox =
            Math.abs(afterReset.box.x - initial.box.x) < 1 &&
            Math.abs(afterReset.box.y - initial.box.y) < 1 &&
            Math.abs(afterReset.box.width - initial.box.width) < 1 &&
            Math.abs(afterReset.box.height - initial.box.height) < 1

          // 3. 工具栏放大/缩小 10% 步进。
          await zoomInButton(viewer).click()
          await expect
            .poll(async () => (await readViewer(viewer, image)).scaleLabel, { timeout: 5_000 })
            .toBe('110%')
          await zoomOutButton(viewer).click()
          await expect
            .poll(async () => (await readViewer(viewer, image)).scaleLabel, { timeout: 5_000 })
            .toBe('100%')

          // 4. 上限 400%、下限 25%，到达边界后对应按钮禁用。
          for (let click = 0; click < 32; click += 1) {
            if (await zoomInButton(viewer).isDisabled()) break
            await zoomInButton(viewer).click()
          }
          const maxState = await readViewer(viewer, image)
          const maxDisabled = await zoomInButton(viewer).isDisabled()
          await fitButton(viewer).click()
          for (let click = 0; click < 10; click += 1) {
            if (await zoomOutButton(viewer).isDisabled()) break
            await zoomOutButton(viewer).click()
          }
          const minState = await readViewer(viewer, image)
          const minDisabled = await zoomOutButton(viewer).isDisabled()
          await fitButton(viewer).click()
          await expect
            .poll(async () => (await readViewer(viewer, image)).scalePercent, { timeout: 5_000 })
            .toBe(100)

          // 5. 按住左键拖拽平移，光标在可抓取与抓取中之间切换。
          for (let click = 0; click < 5; click += 1) await zoomInButton(viewer).click()
          await expect
            .poll(async () => (await readViewer(viewer, image)).scalePercent, { timeout: 5_000 })
            .toBe(150)
          const beforeDrag = await readViewer(viewer, image)
          const dragStart = centerOf(surfaceBox)
          await page.mouse.move(dragStart.x, dragStart.y)
          await page.mouse.down()
          await expect.poll(() => surfaceCursor(viewer), { timeout: 5_000 }).toBe('grabbing')
          const cursorWhileDragging = await surfaceCursor(viewer)
          await page.mouse.move(dragStart.x + 70, dragStart.y + 45, { steps: 8 })
          await page.waitForTimeout(120)
          const duringDrag = await readViewer(viewer, image)
          await page.mouse.up()
          await expect.poll(() => surfaceCursor(viewer), { timeout: 5_000 }).toBe('grab')
          const cursorAfterDrag = await surfaceCursor(viewer)
          const shiftX = duringDrag.box.x - beforeDrag.box.x
          const shiftY = duringDrag.box.y - beforeDrag.box.y
          await runtime.captureScreenshot({
            name: 'image-drag-pan-zoomed',
            message: '150% 下拖拽后图片随鼠标平移，工具条保持显示 150%。'
          })

          // 6. 双击画面恢复 100% 并居中。
          await fitButton(viewer).click()
          for (let click = 0; click < 2; click += 1) await zoomInButton(viewer).click()
          await expect
            .poll(async () => (await readViewer(viewer, image)).scalePercent, { timeout: 5_000 })
            .toBe(120)
          const dblclickPoint = centerOf(surfaceBox)
          await page.mouse.dblclick(dblclickPoint.x, dblclickPoint.y)
          await expect
            .poll(async () => (await readViewer(viewer, image)).scalePercent, { timeout: 5_000 })
            .toBe(100)
          const afterDoubleClick = await readViewer(viewer, image)
          const doubleClickResets =
            Math.abs(afterDoubleClick.box.x - initial.box.x) < 1 &&
            Math.abs(afterDoubleClick.box.y - initial.box.y) < 1

          // 7. 切换图片后视图重置为 100%；磁盘源文件保持原字节。
          for (let click = 0; click < 5; click += 1) await zoomInButton(viewer).click()
          await expect
            .poll(async () => (await readViewer(viewer, image)).scalePercent, { timeout: 5_000 })
            .toBe(150)
          await openWorkbenchWorkspaceFile(runtime, SECOND_IMAGE)
          await waitForLoadedImage(page, SECOND_IMAGE)
          image = viewer.locator(`img[alt="${SECOND_IMAGE}"]`)
          const switched = await readViewer(viewer, image)
          const firstOnDisk = await fs.readFile(firstPath)
          const secondOnDisk = await fs.readFile(secondPath)
          await runtime.captureScreenshot({
            name: 'image-switch-reset',
            message: '切换到另一张图片后缩放复位为 100%。'
          })

          const firstUnchanged = firstOnDisk.equals(firstBytes)
          const secondUnchanged = secondOnDisk.equals(secondBytes)
          await assertNoWorkbenchFakeSignals(runtime)

          return {
            initialLabel: initial.scaleLabel,
            initialCursor,
            zoomedByWheelLabel: zoomedByWheel.scaleLabel,
            driftX,
            driftY,
            resetRestoresBox,
            maxLabel: maxState.scaleLabel,
            maxDisabled,
            minLabel: minState.scaleLabel,
            minDisabled,
            cursorWhileDragging,
            cursorAfterDrag,
            shiftX,
            shiftY,
            doubleClickResets,
            switchedLabel: switched.scaleLabel,
            switchedBoxMatchesFit:
              Math.abs(switched.box.x - initial.box.x) < 1 &&
              Math.abs(switched.box.y - initial.box.y) < 1,
            firstUnchanged,
            secondUnchanged
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.initialLabel === '100%' &&
              result.initialCursor === 'grab' &&
              Number.parseInt(result.zoomedByWheelLabel, 10) > 100 &&
              result.driftX < 3 &&
              result.driftY < 3 &&
              result.resetRestoresBox &&
              result.maxLabel === '400%' &&
              result.maxDisabled &&
              result.minLabel === '25%' &&
              result.minDisabled &&
              result.cursorWhileDragging === 'grabbing' &&
              result.cursorAfterDrag === 'grab' &&
              Math.abs(result.shiftX - 70) < 3 &&
              Math.abs(result.shiftY - 45) < 3 &&
              result.doubleClickResets &&
              result.switchedLabel === '100%' &&
              result.switchedBoxMatchesFit &&
              result.firstUnchanged &&
              result.secondUnchanged,
            {
              name: 'workbench-image-preview-zoom-pan',
              message:
                '右侧栏图片预览应支持指针锚定滚轮缩放（25%–400%）、按钮步进与复位、拖拽平移与抓取光标、双击复位、切图重置，并保持源文件字节不变。',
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