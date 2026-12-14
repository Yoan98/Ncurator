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
        description: '在真实窗口打开和终止子任务与绘画，查看绘画成品。',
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
              entry: 'disc.svg',
              canvas: { width: 96, height: 96 },
              durationSeconds: 1
            })
          )
          await fs.writeFile(
            path.join(setup.workspace.rootPath, 'disc.svg'),
            '<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96"><circle cx="48" cy="48" r="32" fill="#3973ae"/></svg>'
          )
          await selectWorkbenchExecutionPermission(page, '完全访问')
          const status = page.getByTestId('workbench-background-task-status')
          const terminate = page.getByTestId('workbench-background-task-terminate')
          const conversation = page.getByTestId('workbench-background-conversation')
          const end = async (kind: 'subagent' | 'drawing', name: string) => {
            const entry = page.getByTestId('workbench-background-' + kind)
            await entry.waitFor({ state: 'visible', timeout: 90_000 })
            const mascot = entry.locator(
              kind === 'drawing' ? '.nc-partner-paint-brush' : '.nc-partner-avatar-hop'
            )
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
            if (kind === 'subagent') {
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
            }
            await runtime.captureScreenshot({
              name: 'background-' + kind + '-running',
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
          await end('subagent', '核对海豹')

          await sendWorkbenchMessage(
            page,
            '请现在加载 drawing 工具组，并立即调用 drawing，name 为「试色水獭」，格式 png，任务是用已有场景 ' +
              scene +
              ' 绘制蓝色圆，把 PNG 保存到 ' +
              png +
              '。主伙伴收到回执后直接回复「绘画已受理」。'
          )
          await end('drawing', '试色水獭')

          const drawingEntry = page.getByTestId('workbench-background-drawing')
          await sendWorkbenchMessage(
            page,
            '请再次调用 drawing 工具，name 为「墨汁鲸」，format 选 png，使用已现成的场景 ' +
              scene +
              '。让子任务通过 ncurator-drawing render --scene "' +
              scene +
              '" --format png --out "' +
              png +
              '" 生成成品，无需修改源码。收到回执后先交付。'
          )
          await drawingEntry.waitFor({ state: 'visible', timeout: 90_000 })
          await drawingEntry.click()
          await expect.poll(() => status.textContent(), { timeout: 120_000 }).toBe('已完成')
          await page.locator('[aria-current="page"]').filter({ hasText: '墨汁鲸' }).waitFor()
          await page.getByRole('button', { name: /绘画伙伴「墨汁鲸」已完成/ }).waitFor()
          await page.getByRole('link', { name: '查看成品' }).waitFor()
          await page.getByRole('link', { name: '打开可编辑场景' }).waitFor()
          const delivery = conversation.getByRole('button', { name: 'blue-disc.png', exact: true })
          await delivery.waitFor()
          await conversation.getByRole('button', { name: 'scene.json' }).waitFor()
          await expect
            .poll(() =>
              delivery
                .locator('img')
                .evaluate((element: HTMLImageElement) => element.naturalWidth)
            )
            .toBe(96)
          await runtime.captureScreenshot({
            name: 'background-drawing-result',
            message: '绘画页签及成品预览'
          })
          return { imageBytes: (await fs.stat(png)).size }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(result.imageBytes > 0, {
            name: 'drawing-with-editable-source',
            message: '绘画产出真实 PNG，右侧详情同时保留场景入口。'
          })
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
