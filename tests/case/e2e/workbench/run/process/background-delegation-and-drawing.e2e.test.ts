import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  revealActivityRow,
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  selectWorkbenchExecutionPermission,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForApplyEntryByFileName,
  waitForWorkbenchAiEvent,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'background-delegation-and-drawing'

describe('Workbench background tasks', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        requirement: 'WB-BACKGROUND-001',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['process'],
        description: '终止普通子任务，随后在终端绘制并预览图片。',
        fixtures: [],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID
          })
          const scene = path.join(setup.workspace.rootPath, 'scene.json')
          const png = path.join(setup.workspace.rootPath, 'blue-disc.png')
          await fs.writeFile(
            scene,
            JSON.stringify({
              entry: 'disc.mjs',
              canvas: { width: 96, height: 96 },
              durationSeconds: 1
            })
          )
          await fs.writeFile(
            path.join(setup.workspace.rootPath, 'disc.mjs'),
            `export function initialize({container}) {
              container.innerHTML='<svg width="96" height="96"><circle cx="48" cy="48" r="32" fill="#3973ae"/></svg>'
            }
            export function renderAt() {}`
          )
          await selectWorkbenchExecutionPermission(page, '完全访问')
          const status = page.getByTestId('workbench-background-task-status')
          const terminate = page.getByTestId('workbench-background-task-terminate')
          const conversation = page.getByTestId('workbench-background-conversation')
          const chat = page.getByTestId(workbenchSelectors.messageList)
          const toggles = chat.locator(
            `[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`
          )
          const avatarPose = (name: string) =>
            chat
              .getByTestId('subagent-task')
              .filter({ hasText: name })
              .evaluate((row) => ({
                status: row.getAttribute('data-status'),
                eyes: getComputedStyle(row.querySelector('.nc-partner-avatar-orbit')!).transform,
                hop: getComputedStyle(row.querySelector('.nc-partner-avatar-hop')!).animationName
              }))
          const expectFront = async (name: string, status: 'completed' | 'cancelled') => {
            await expect.poll(() => avatarPose(name)).toEqual({ status, eyes: 'none', hop: 'none' })
          }
          const end = async (name: string) => {
            const entry = page.getByTestId('workbench-background-subagent')
            await entry.waitFor({ state: 'visible', timeout: 90_000 })
            const mascot = entry.locator('.nc-partner-avatar-hop')
            const animation = () =>
              mascot.evaluate((element) => getComputedStyle(element).animationName)
            await expect.poll(animation, { timeout: 15_000 }).not.toBe('none')
            await page.emulateMedia({ reducedMotion: 'reduce' })
            await expect.poll(animation).toBe('none')
            await page.emulateMedia({ reducedMotion: 'no-preference' })
            // The live task outlasts the foreground response and must survive history projection.
            await chat.locator('[data-testid^="' + workbenchSelectors.assistantFinalAnswerPrefix + '-"]')
              .last().waitFor({ state: 'visible' })
            await page.reload()
            await entry.waitFor({ state: 'visible' })
            await entry.click()
            const selected = page.locator('[aria-current="page"]').filter({ hasText: name })
            await expect.poll(() => selected.count()).toBe(1)
            await expect.poll(() => conversation.textContent()).not.toBe('')
            const tools = conversation.locator('details').filter({ hasText: sleep }).last()
            await revealActivityRow(
              tools.locator('[data-process-item-id]').filter({ hasText: sleep }).first()
            )
            const toggle = toggles.first()
            if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
            const avatar = page.getByTestId('subagent-task').filter({ hasText: name }).first()
            await expect
              .poll(() => avatarPose(name))
              .toEqual({
                status: 'running',
                eyes: expect.not.stringMatching(/^none$/),
                hop: 'nc-partner-side-hop'
              })
            await revealActivityRow(avatar)
            const dispatch = chat.locator('[data-activity-group="delegate_to_subagent"] > summary').first()
            // The foreground answer has taken over, even though the child is still running.
            const portrait = dispatch.locator('[data-process-icon-kind="dispatch"]')
            expect(await portrait.isVisible()).toBe(true)
            expect(await portrait.getAttribute('data-active')).toBeNull()
            expect(await portrait.evaluate((el) => el.getAnimations({ subtree: true }).length)).toBe(0)
            await avatar.focus()
            const tooltip = page.locator('[data-testid="task-process-tooltip"]:visible')
            await tooltip.waitFor({ state: 'visible', timeout: 5000 })
            expect(await tooltip.textContent()).toBe(name + ' · 运行中')
            expect(await avatar.locator('.nc-partner-avatar-stage').evaluate((element) => ({
              size: element.clientWidth,
              filter: getComputedStyle(element).filter
            }))).toEqual({ size: 16, filter: 'none' })
            await runtime.captureScreenshot({
              name: 'background-subagent-running',
              message: '右侧详情保留静态标签与底部终止按钮。'
            })
            await terminate.press('Enter')
            await expect.poll(() => status.textContent(), { timeout: 10_000 }).toBe('已终止')
            await expect.poll(() => entry.count()).toBe(0)
            await expect.poll(() => selected.count()).toBe(1)
            expect(await conversation.isVisible()).toBe(true)
            const receipt = page.getByTestId(workbenchSelectors.taskReceipt)
            if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
            await expect.poll(() => receipt.count()).toBe(1)
            await expectFront(name, 'cancelled')
            await expect.poll(() => dispatch.locator('[data-active]').count()).toBe(0)
            expect(await receipt.evaluate((el) => el.closest('details')?.querySelector('summary')?.textContent)).toBe('已终止 1 个小伙伴的任务')
            expect(await receipt.textContent()).toBe(name)
            expect(
              await page.getByText(`用户已终止子 agent「${name}」。`, { exact: true }).count()
            ).toBe(0)
            await toggle.click()
            expect(await receipt.count()).toBe(0)
            expect(await selected.count()).toBe(1)
            await page.getByRole('button', { name: '关闭 ' + name, exact: true }).click()
            await expect.poll(() => selected.count()).toBe(0)
            await toggle.click()
            await revealActivityRow(receipt)
            await receipt.getByRole('button').press('Enter')
            await tooltip.waitFor({ state: 'hidden' })
            await expect.poll(() => selected.count()).toBe(1)
            await expect.poll(() => status.textContent()).toBe('已终止')
            await runtime.captureScreenshot({
              name: 'background-subagent-receipt',
              message: '展开整轮过程后，从左侧回传行打开对应子任务。'
            })
          }
          const sleep = process.platform === 'win32' ? 'Start-Sleep -Seconds 45' : 'sleep 45'
          await sendWorkbenchMessage(
            page,
            '现在用 delegate_to_subagent 派发唯一一个名称为「核对海豹」的子任务。交给它的原始任务是：先用 terminal_run 执行 ' +
              sleep +
              '，结束后回复独立核对完毕。主伙伴收到派发回执后立即交付一句「已发出」。'
          )
          await end('核对海豹')
          await sendWorkbenchMessage(
            page,
            `请直接在终端使用内置绘画引擎，将已有场景 ${scene} 渲染到 ${png}，无需修改源文件。`
          )
          await (await waitForApplyEntryByFileName(page, 'blue-disc.png')).click()
          const preview = page.locator('img[alt="blue-disc.png"]').last()
          await preview.waitFor({ state: 'visible' })
          await expect
            .poll(() => preview.evaluate((img: HTMLImageElement) => img.naturalWidth))
            .toBe(96)
          expect(await page.getByTestId('workbench-background-drawing').count()).toBe(0)
          await runtime.captureScreenshot({
            name: 'terminal-drawing-result',
            message: '终端绘制的 PNG 使用通用文件预览'
          })
          const dispatchToggle = toggles.nth(await toggles.count())
          await sendWorkbenchMessage(
            page,
            '现在用 delegate_to_subagent 派发唯一一个名为「校对鲸」的子任务，进行消息回传测试，让它原样回复纯文本「已收到测试编号 WB-727」。收到回传后你只回复「核对结束」。'
          )
          const delivery = await waitForWorkbenchAiEvent(runtime, {
            name: 'completed-subagent-result',
            matches: (event) =>
              event.type === 'background_task_updated' &&
              event.task.name === '校对鲸' &&
              event.task.status === 'completed'
          })
          if (delivery.type !== 'background_task_updated') throw new Error('缺少子任务完成记录')
          const resultText = delivery.task.messages
            .find((item) => item.kind === 'result')
            ?.text.trim()
          if (!resultText?.includes('WB-727')) throw new Error('子任务未返回测试编号')
          const receipts = page.getByTestId(workbenchSelectors.taskReceipt)
          const completed = receipts.filter({ hasText: '校对鲸' })
          const finalAnswer = chat
            .locator(`[data-testid^="${workbenchSelectors.assistantFinalAnswerPrefix}-"]`)
            .filter({ hasText: '核对结束' })
            .last()
          const expandCompleted = async () => {
            await finalAnswer.waitFor({ state: 'visible', timeout: 90_000 })
            await expect.poll(() => toggles.last().getAttribute('aria-expanded')).toBe('false')
            expect(await completed.count()).toBe(0)
            await toggles.last().click()
            await revealActivityRow(completed)
            expect(await completed.getByRole('button').count()).toBe(1)
            await completed.getByRole('button').hover()
            expect(
              await completed
                .locator('.nc-activity-label')
                .evaluate((el) => getComputedStyle(el).textDecorationLine)
            ).toBe('underline')
            expect(await completed.count()).toBe(1)
            // The return may have woken a new run. Also inspect the original dispatch row.
            if ((await dispatchToggle.getAttribute('aria-expanded')) === 'false')
              await dispatchToggle.click()
            await expectFront('校对鲸', 'completed')
            expect(
              await completed.evaluate((row) => {
                const heading = row.closest('details')!.querySelector('summary')!
                const icon = heading.querySelector('[data-process-icon-kind="success"]')
                return icon && !icon.hasAttribute('data-active') &&
                  icon.querySelector('path')?.getAttribute('d') === row.querySelector('path')?.getAttribute('d')
              })
            ).toBe(true)
            expect(
              await completed.evaluate((row) => {
                const button = row.querySelector('button')!
                return (
                  Math.abs(button.getBoundingClientRect().left - row.getBoundingClientRect().left) <
                    1 && getComputedStyle(button).backgroundColor === 'rgba(0, 0, 0, 0)'
                )
              })
            ).toBe(true)
          }
          await expandCompleted()
          expect(await completed.textContent()).toBe('校对鲸')
          await completed.getByRole('button').click()
          await expect.poll(() => status.textContent()).toBe('已完成')
          const result = conversation.locator(
            '[data-testid^="' + workbenchSelectors.assistantFinalAnswerPrefix + '-"]'
          )
          await expect.poll(() => result.last().textContent()).toContain(resultText)
          const order = await receipts.allTextContents()
          expect(order).toEqual(['核对海豹', '校对鲸'])
          await page.reload()
          await expandCompleted()
          expect(await receipts.allTextContents()).toEqual(['校对鲸'])
          await toggles.first().click()
          await expect.poll(() => receipts.allTextContents()).toEqual(order)
          await completed.getByRole('button').click()
          await expect.poll(() => result.last().textContent()).toContain(resultText)
          await runtime.captureScreenshot({
            name: 'background-completed-receipt',
            message: '刷新后展开过程，左侧显示单行回传，完整结果显示在右侧。'
          })
          return { imageBytes: (await fs.stat(png)).size }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(result.imageBytes > 0, {
            name: 'drawing-with-editable-source',
            message: '普通终端产出可预览的真实 PNG。'
          })
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
