import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  selectWorkbenchExecutionPermission,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForApplyEntryByFileName,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'background-delegation-and-drawing'

describe('Workbench background tasks', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['process'],
        description: '终止普通子任务，随后在终端绘制并预览图片。',
        fixtures: [],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID,
            workspaceContents: 'empty'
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
            await entry.click()
            const selected = page.locator('[aria-current="page"]').filter({ hasText: name })
            await expect.poll(() => selected.count()).toBe(1)
            await expect.poll(() => conversation.textContent()).not.toBe('')
            const tools = conversation.locator('details').filter({ hasText: sleep }).last()
            await tools.locator('summary').first().click({ timeout: 40_000 })
            await tools
              .locator('[data-process-item-id]')
              .filter({ hasText: sleep })
              .first()
              .waitFor({ state: 'visible' })
            const toggle = page
              .locator(`[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`)
              .first()
            if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
            const avatar = page.getByTestId('subagent-task').filter({ hasText: name }).first()
            await avatar.focus()
            const cloud = page.getByTestId('subagent-thought')
            await cloud.waitFor({ state: 'visible', timeout: 5000 })
            const lines = cloud.locator('.nc-subagent-thought-lines')
            expect(
              await lines.evaluate((element) => {
                const height = parseFloat(getComputedStyle(element).lineHeight)
                return element.clientHeight % height === 0 && element.clientHeight <= height * 3
              })
            ).toBe(true)
            await runtime.captureScreenshot({
              name: 'background-subagent-running',
              message: '右侧详情保留静态标签与底部终止按钮。'
            })
            await terminate.press('Enter')
            await expect.poll(() => status.textContent(), { timeout: 10_000 }).toBe('已终止')
            await expect.poll(() => entry.count()).toBe(0)
            await expect.poll(() => selected.count()).toBe(1)
            expect(await conversation.isVisible()).toBe(true)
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
