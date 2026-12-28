import fs from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  setupWorkbenchWithTempWorkspace,
  openWorkbenchWorkspaceFile,
  workbenchSelectors,
  waitForWorkbenchAiRunCompletion,
  recordWorkbenchAiEvidence,
  collectWorkbenchLlmIoRecords,
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'video-feedback-workbench'
describe('video feedback workbench', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 切回预览后保留编辑时的播放位置与倍速，长视频按需加载另验。
          'WB-PANEL-006-AC5',
          'WB-VIDEO-002-AC1',
          'WB-VIDEO-002-AC2',
          'WB-VIDEO-002-AC3',
          'WB-VIDEO-002-AC4',
          'WB-VIDEO-002-AC5',
          'WB-VIDEO-002-AC6',
          'WB-VIDEO-002-AC7',
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'result',
        groups: ['preview'],
        description: '真实播放器、标注草稿、多模态发送和独立的下一轮标注。',
        fixtures: ['tests/fixtures/workspace/media/source-a.mp4'],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID,
            prepareWorkspace: async (root) =>
              fs.rename(
                path.join(root, 'media', 'source-a.mp4'),
                path.join(root, 'source-a.mp4')
              )
          })
          await openWorkbenchWorkspaceFile(runtime, 'source-a.mp4')
          if (await page.getByPlaceholder('筛选文件…').isVisible())
            await page.getByTestId(workbenchSelectors.workspaceExplorerToggle).click()
          await page
            .getByTestId('workbench-video-preview')
            .locator('[data-video-state="ready"]')
            .waitFor({ timeout: 30000 })
          const toolbar = page.getByTestId(workbenchSelectors.documentToolbar)
          const toggle = (name: string) =>
            toolbar.getByRole('button', { name, exact: true }).click()
          await toggle('编辑')
          const editor = page.getByTestId('video-workbench')
          const stage = editor.locator('.nc-video-stage')
          const film = editor.getByRole('slider', { name: '视频时间线' })
          const button = (name: string) => editor.getByRole('button', { name, exact: true })
          const frameOpinion = editor.getByRole('textbox', { name: '画面文字意见', exact: true })
          const rangeOpinion = editor.getByRole('textbox', { name: '片段意见', exact: true })
          const composer = page.getByTestId(workbenchSelectors.input)
          const field = page.getByTestId(workbenchSelectors.referenceField)
          const group = field.locator('[data-role="video-feedback-group"]')
          const tokens = group.locator('[data-role="video-feedback"]')
          const timeButton = '[data-role="video-feedback-time"]'
          const expandCard = async (card: typeof group) => {
            const heading = card.locator('button[aria-expanded]')
            await heading.waitFor()
            expect(await heading.getAttribute('aria-expanded')).toBe('false')
            expect(await card.locator('img').count()).toBe(0)
            await heading.click()
            await card.locator('[data-role="video-feedback"]').first().waitFor()
          }
          const playerUrl = () =>
            editor.locator('video').evaluate((v: HTMLVideoElement) => v.currentSrc)
          const pin = editor.locator('.nc-video-dot')
          const bands = editor.locator('.nc-video-band')
          const drag = async (x: number, y: number, dx: number, dy: number) => {
            await page.mouse.move(x, y)
            await page.mouse.down()
            await page.mouse.move(x + dx, y + dy, { steps: 8 })
            await page.mouse.up()
          }
          const dragHandle = async (locator: import('playwright').Locator, dx: number, dy = 0) => {
            const b = (await locator.boundingBox())!
            await drag(b.x + b.width / 2, b.y + b.height / 2, dx, dy)
          }
          const at = () =>
            editor.locator('video').evaluate((player: HTMLVideoElement) => player.currentTime)
          const save = async () => {
            await button('保存').click()
            await button('保存').waitFor({ state: 'hidden', timeout: 15000 })
          }
          await film.waitFor()
          expect(await editor.getByRole('textbox').count()).toBe(0)
          const geometry = () =>
            Promise.all([stage.boundingBox(), button('播放').boundingBox(), film.boundingBox()])
          const beforeText = await geometry()
          await button('文字意见').click()
          expect(await geometry()).toEqual(beforeText)
          const card = editor.locator('.nc-video-text-opinion')
          const lower = (await card.boundingBox())!
          await button('移到画面上方').click()
          expect((await card.boundingBox())!.y).toBeLessThan(lower.y)
          await button('移到画面下方').click()
          expect(await geometry()).toEqual(beforeText)
          expect(await button('保存').isDisabled()).toBe(true)
          await frameOpinion.fill('开头文字说明。')
          await save()
          await group.waitFor()
          await runtime.captureScreenshot({
            name: 'video-feedback-collapsed',
            message: '单条意见也默认收起。'
          })
          await expandCard(group)
          await pin.click()
          await frameOpinion.fill('')
          expect(await frameOpinion.inputValue()).toBe('')
          expect(await button('保存').isDisabled()).toBe(true)
          await button('取消').click()
          expect(await tokens.innerText()).toContain('开头文字说明。')
          await composer.fill('临时说明')
          await composer.fill('')
          expect(await tokens.innerText()).toContain('开头文字说明。')
          expect(await page.getByTestId(workbenchSelectors.sendButton).isEnabled()).toBe(true)
          await composer.fill('保留这句')
          const initialUrl = await playerUrl()
          await tokens.locator(timeButton).click()
          await frameOpinion.waitFor()
          expect(await playerUrl()).toBe(initialUrl)
          await frameOpinion.fill('正在编辑的意见')
          await tokens.hover()
          await tokens.getByRole('button', { name: '移除这处意见' }).click()
          await pin.waitFor({ state: 'hidden' })
          expect(await frameOpinion.isVisible()).toBe(false)
          expect(await group.count()).toBe(0)
          expect(await composer.innerText()).toContain('保留这句')
          await composer.fill('')
          await expect
            .poll(
              () =>
                film
                  .locator('img')
                  .evaluateAll(
                    (images) =>
                      images.filter(
                        (image) =>
                          (image as HTMLImageElement).complete &&
                          (image as HTMLImageElement).naturalWidth > 0
                      ).length
                  ),
              { timeout: 30000 }
            )
            .toBe(12)
          await button('下一帧').click()
          const stepped = await at()
          await editor.getByLabel('播放速度').selectOption('1.5')
          await toggle('预览')
          const preview = page.getByTestId('workbench-video-preview')
          const resume = await preview
            .locator('video')
            .evaluate((v: HTMLVideoElement) => [v.currentTime, v.playbackRate])
          expect(resume).toEqual([stepped, 1.5])
          await toggle('编辑')
          await button('播放').click()
          await expect.poll(at).toBeGreaterThan(0.3)
          await button('暂停').click()
          await button('框选').click()
          const bounds = (await stage.boundingBox())!
          await drag(
            bounds.x + bounds.width * 0.12,
            bounds.y + bounds.height * 0.2,
            bounds.width * 0.28,
            bounds.height * 0.38
          )
          const first = editor.getByRole('textbox', { name: '修改意见 1', exact: true })
          await first.waitFor()
          const empty = (await editor.locator('.empty-opinion').count()) === 1
          await first.fill('这个区域稍微提亮。')
          const filled = (await editor.locator('.has-opinion').count()) === 1
          await runtime.captureScreenshot({ name: 'video-mark', message: '框选与编号旁的输入区。' })
          await save()
          await expandCard(group)
          await tokens.locator('img').waitFor()
          await button('意见 1').click()
          await toggle('预览')
          await toggle('编辑')
          expect(await editor.getByRole('textbox').count()).toBe(0)
          await button('意见 1').click()
          await first.fill('这个区域稍微提亮，颜色保持。')
          await button('意见 1').click()
          await first.waitFor({ state: 'hidden' })
          expect(await button('意见 1').evaluate((el) => getComputedStyle(el).outlineStyle)).toBe(
            'none'
          )
          await button('文字意见').click()
          await frameOpinion.fill('保留当前画面。')
          await save()
          expect(await tokens.innerText()).not.toContain('颜色保持')
          expect(await tokens.innerText()).toContain('保留当前画面。')
          const rectangle = editor.locator('.nc-video-marks rect').first()
          const beforeX = Number(await rectangle.getAttribute('x'))
          await dragHandle(rectangle, 14, 5)
          const moved = Number(await rectangle.getAttribute('x')) > beforeX
          // Moving a saved mark persists its new screenshot before editing resumes.
          await expect.poll(() => first.isEnabled(), { timeout: 15000 }).toBe(true)
          const oldWidth = Number(await rectangle.getAttribute('width'))
          const resizeHandle = editor.locator('.nc-video-handle.ne')
          await resizeHandle.hover()
          await dragHandle(resizeHandle, 10, -7)
          await expect.poll(() => first.isEnabled(), { timeout: 15000 }).toBe(true)
          const resized = Number(await rectangle.getAttribute('width')) > oldWidth
          await save()
          await button('箭头').click()
          await drag(
            bounds.x + bounds.width * 0.68,
            bounds.y + bounds.height * 0.18,
            bounds.width * 0.12,
            bounds.height * 0.4
          )
          const second = editor.getByRole('textbox', { name: '修改意见 2', exact: true })
          await second.fill('这个方向保持不变。')
          const arrowLine = editor.locator('.nc-video-marks line').first()
          const oldEnd = Number(await arrowLine.getAttribute('x2'))
          await dragHandle(editor.locator('.nc-video-handle.end'), 10, -6)
          const arrowAdjusted = Number(await arrowLine.getAttribute('x2')) > oldEnd
          await save()
          await button('文字意见').click()
          await frameOpinion.fill('整帧不要裁切。')
          await save()
          expect(await tokens.count()).toBe(1)
          expect(await tokens.innerText()).toContain('颜色保持')
          const anchorTime = await at()
          const strip = (await film.boundingBox())!
          const nearX = strip.x + (anchorTime / 4) * strip.width + 4
          const centerY = strip.y + strip.height / 2
          await page.mouse.click(nearX, centerY)
          const snapped =
            Math.abs(Number(await film.getAttribute('aria-valuenow')) - anchorTime) < 0.001
          await page.keyboard.down('Alt')
          await page.mouse.click(nearX, centerY)
          await page.keyboard.up('Alt')
          const bypassed =
            Math.abs(Number(await film.getAttribute('aria-valuenow')) - anchorTime) > 0.001
          await pin.click()
          await frameOpinion.fill('整帧不要裁切，保留原构图。')
          await save()
          await button('选段').click()
          await rangeOpinion.fill('这个片段降低背景音乐。')
          const start = editor.locator('.nc-video-grip').first(),
            end = editor.locator('.nc-video-grip').last()
          const heading = editor.locator('.nc-video-opinion-heading')
          const startLabel = heading.getByRole('button', { name: '选段起点' })
          const endLabel = heading.getByRole('button', { name: '选段终点' })
          const initial = await startLabel.innerText()
          await dragHandle(start, strip.width * 0.05)
          expect(await startLabel.innerText()).not.toBe(initial)
          await dragHandle(end, -strip.width * 0.36)
          const beforeStep = await endLabel.innerText()
          await end.press('ArrowLeft')
          expect(await endLabel.innerText()).not.toBe(beforeStep)
          await startLabel.click()
          const inPoint = await at()
          await endLabel.click()
          const outPoint = await at()
          expect(outPoint - inPoint).toBeGreaterThan(0.2)
          await button('播放').click()
          await expect
            .poll(async () => editor.locator('video').evaluate((v: HTMLVideoElement) => v.paused), {
              timeout: 5000
            })
            .toBe(true)
          expect(await at()).toBeCloseTo(outPoint, 2)
          await startLabel.click()
          await runtime.captureScreenshot({
            name: 'video-range',
            message: '选段边界、时长与片段意见。'
          })
          await save()
          await expect.poll(() => tokens.count()).toBe(2)
          const rangeId = await tokens.last().getAttribute('data-feedback-id')
          const rangeLabel = await tokens.last().innerText()
          expect(rangeLabel).toContain('这个片段降低背景音乐')
          await tokens.last().locator(timeButton).click()
          expect(await rangeOpinion.inputValue()).toContain('降低背景音乐')
          expect(await playerUrl()).toBe(initialUrl)
          await dragHandle(bands, strip.width * 0.1)
          await rangeOpinion.fill('不应保存的改动')
          await button('取消').click()
          expect(await tokens.last().innerText()).toBe(rangeLabel)
          await bands.click()
          expect(await rangeOpinion.inputValue()).toContain('降低背景音乐')
          await startLabel.click()
          expect(await at()).toBeCloseTo(inPoint, 2)
          await dragHandle(bands, strip.width * 0.1)
          await startLabel.click()
          const shifted = await at()
          expect(shifted).toBeGreaterThan(inPoint)
          await endLabel.click()
          expect((await at()) - shifted).toBeCloseTo(outPoint - inPoint, 2)
          await startLabel.click()
          await rangeOpinion.fill('这段背景音乐降低一半。')
          await save()
          expect(await tokens.count()).toBe(2)
          expect(await tokens.last().getAttribute('data-feedback-id')).toBe(rangeId)
          expect(await tokens.last().innerText()).toContain('降低一半')
          await button('选段').click()
          await rangeOpinion.fill('重叠片段的独立意见。')
          await save()
          await expect.poll(() => bands.count()).toBe(2)
          expect((await bands.first().boundingBox())!.y).not.toBe(
            (await bands.last().boundingBox())!.y
          )
          const overlapping = editor.getByRole('button', { name: /编辑选段 .*重叠片段/ })
          const savedY = await overlapping.evaluate((el: HTMLElement) => el.offsetTop)
          await overlapping.click()
          expect(await rangeOpinion.inputValue()).toBe('重叠片段的独立意见。')
          expect(
            await editor
              .locator('.nc-video-band[aria-current=true]')
              .evaluate((el: HTMLElement) => el.offsetTop)
          ).toBe(savedY)
          await button('删除这段意见').click()
          await expect.poll(() => tokens.count()).toBe(2)
          expect(await tokens.last().getAttribute('data-feedback-id')).toBe(rangeId)
          await pin.click()
          await button('文字意见').click()
          const supplement = '这次先不要改文件，只根据截图简述画面和意见。'
          await composer.click()
          await page.keyboard.insertText(supplement)
          expect(await composer.innerText()).toBe(supplement)
          expect(await group.count()).toBe(1)
          const header = group.getByRole('button', { name: /source-a\.mp4.*2 处意见/ })
          await header.click()
          expect(await tokens.count()).toBe(0)
          expect(await composer.innerText()).toBe(supplement)
          await header.click()
          await tokens.last().locator('img').waitFor()
          await tokens.first().locator('img').click()
          const previewModal = page.getByTestId(workbenchSelectors.attachmentPreviewModal)
          await previewModal.waitFor()
          await page.keyboard.press('Escape')
          await previewModal.waitFor({ state: 'hidden' })
          await composer.click()
          const readImages = (list: typeof tokens) =>
            list.locator('img').evaluateAll(async (images: HTMLImageElement[]) =>
              Promise.all(
                images.map(async (image) => {
                  const bytes = await (await fetch(image.src)).blob()
                  return new Promise<string>((resolve, reject) => {
                    const reader = new FileReader()
                    reader.onload = () => resolve(String(reader.result))
                    reader.onerror = () => reject(reader.error)
                    reader.readAsDataURL(bytes)
                  })
                })
              )
            )
          const screenshots = await readImages(tokens)
          const hashes = screenshots.map((url) => createHash('sha256').update(url).digest('hex'))
          expect(new Set(hashes).size).toBe(2)
          await runtime.captureScreenshot({
            name: 'video-feedback-editing',
            message: '同一视频的两处意见与独立补充说明。'
          })
          await bands.click()
          await rangeOpinion.fill('这条未保存的修改留在工作台。')
          const started = Date.now()
          await composer.press('Enter')
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            started,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, evidence, 0.8)
          expect(await group.count()).toBe(0)
          expect(await pin.count()).toBe(0)
          expect(await bands.count()).toBe(0)
          expect(await editor.getByRole('textbox').count()).toBe(0)
          expect(await editor.locator('.nc-video-marks rect, .nc-video-marks line').count()).toBe(0)
          const historyGroup = page
            .locator('[data-find-chat="user"] [data-role="video-feedback-group"]')
            .filter({ hasText: 'source-a.mp4' })
          await expandCard(historyGroup)
          const historyNotes = historyGroup.locator('[data-role="video-feedback"]')
          const history = historyNotes.filter({ hasText: '保留原构图' }).last()
          await history.waitFor()
          const historyText = await history.innerText()
          const rangeHistory = historyNotes.filter({ hasText: '降低一半' }).last()
          await rangeHistory.waitFor()
          expect(await historyGroup.count()).toBe(1)
          await expect.poll(() => historyGroup.locator('img').count()).toBe(2)
          expect(await historyGroup.getByRole('button', { name: '移除这处意见' }).count()).toBe(0)
          expect(
            await page.getByTestId(workbenchSelectors.userMessageReferences).last().innerText()
          ).toBe(supplement)
          expect(await page.getByRole('button', { name: '展开全文', exact: true }).count()).toBe(0)
          await historyGroup.scrollIntoViewIfNeeded()
          await runtime.captureScreenshot({
            name: 'video-feedback-message',
            message: '发送后的整帧、编号和片段意见与用户补充说明。'
          })
          const io = await collectWorkbenchLlmIoRecords(runtime)
          const request = io
            .flatMap((record) => record.requestWire?.messages || [])
            .find((message) => message.role === 'human' && message.content.includes(supplement))
          expect(request).toBeDefined()
          const parts = JSON.parse(request!.content)
          expect(parts).toEqual([
            {
              type: 'text',
              text: expect.stringContaining(`<用户诉求>\n${supplement}\n</用户诉求>`)
            },
            { type: 'image_url', image_url: { url: expect.stringContaining(hashes[0]) } },
            { type: 'text', text: expect.stringContaining('这段背景音乐降低一半。') },
            { type: 'image_url', image_url: { url: expect.stringContaining(hashes[1]) } },
            { type: 'text', text: expect.stringContaining('</视频修改意见>') }
          ])
          expect(parts[0].text).toContain(
            '整帧不要裁切，保留原构图。\n1. 这个区域稍微提亮，颜色保持。\n2. 这个方向保持不变。'
          )
          expect(parts[1].image_url.url).toContain('data:image/png;base64')
          expect(parts[2].text).toContain('时间段：[')
          expect(parts[2].text).toContain('截图时间：')
          expect(request!.content.match(/<视频修改意见>/g)).toHaveLength(1)
          expect(request!.content.match(/保留原构图/g)).toHaveLength(1)
          expect(request!.content).not.toMatch(/对应截图：|用户引用的文档|用户@的资源|geometry/)
          const multimodal = hashes.every((hash) => request!.content.includes(hash))
          expect(request!.content).not.toMatch(/版本文件|版本：|video-reference-|未保存的修改/)
          expect(await historyNotes.locator(timeButton).count()).toBe(0)
          const root = await runtime.electronApp.evaluate(
            ({ app }) => process.env.NCURATOR_USER_DATA_PATH || app.getPath('userData')
          )
          const files = await fs.readdir(path.join(root, 'partners'), { recursive: true })
          expect(files.some((file) => /video-reference-|video-snapshots|freeze-/.test(file))).toBe(
            false
          )
          expect(files.some((file) => file.endsWith('.mp4'))).toBe(false)
          await history.locator('img').click()
          await previewModal.waitFor()
          await page.keyboard.press('Escape')
          await previewModal.waitFor({ state: 'hidden' })
          expect(await playerUrl()).toBe(initialUrl)
          expect(await pin.count()).toBe(0)
          expect(await bands.count()).toBe(0)
          await button('文字意见').click()
          expect(await frameOpinion.inputValue()).toBe('')
          await frameOpinion.fill('新一轮的独立意见。')
          await save()
          await expandCard(group)
          expect(await tokens.count()).toBe(1)
          expect(await tokens.innerText()).toContain('新一轮的独立意见。')
          expect(await tokens.innerText()).not.toContain('保留原构图')
          const historyImages = await readImages(historyNotes)
          const historyMatches =
            historyImages.length === screenshots.length &&
            historyImages.every((image, index) => image === screenshots[index])
          expect(await history.innerText()).toBe(historyText)
          await runtime.captureScreenshot({
            name: 'video-feedback-history',
            message: '新一轮独立标注，已发送截图和文字保持原样。'
          })
          await tokens.hover()
          await tokens.getByRole('button', { name: '移除这处意见' }).click()
          await pin.waitFor({ state: 'hidden' })
          await page
            .locator(`[data-testid^="${workbenchSelectors.userMessageEditButtonPrefix}-"]`)
            .last()
            .click()
          await page.getByTestId(workbenchSelectors.editMessageConfirmButton).click()
          await expandCard(group)
          await expect.poll(() => tokens.count()).toBe(2)
          expect(await tokens.locator(timeButton).count()).toBe(0)
          expect(await pin.count()).toBe(0)
          expect(await bands.count()).toBe(0)
          await tokens.last().hover()
          await tokens.last().getByRole('button', { name: '移除这处意见' }).click()
          await expect.poll(() => tokens.count()).toBe(1)
          return {
            stepped,
            empty,
            filled,
            moved,
            resized,
            arrowAdjusted,
            snapped,
            bypassed,
            historyText,
            historyMatches,
            multimodal
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.stepped > 0 &&
              result.empty &&
              result.filled &&
              result.moved &&
              result.resized &&
              result.arrowAdjusted &&
              result.snapped &&
              result.bypassed,
            {
              name: 'video-annotation-interactions',
              message: '逐帧与框选的空实状态、拖动和输入框操作正确。',
              data: result
            }
          )
          await runtime.assertThat(
            result.historyMatches &&
              result.multimodal &&
              result.historyText.includes('颜色保持') &&
              result.historyText.includes('保留原构图'),
            {
              name: 'video-feedback-message',
              message: '发送保留最新意见，并实际输入多模态图片。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS + 180000
  )
})
