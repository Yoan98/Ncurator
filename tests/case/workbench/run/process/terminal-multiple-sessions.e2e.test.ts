import { describe, expect, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  revealActivityRow,
  workbenchSelectors,
  assertNoWorkbenchFakeSignals,
  collectWorkbenchAiRunEvents,
  recordWorkbenchAiEvidence,
  selectWorkbenchExecutionPermission,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForWorkbenchAiEvent,
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'terminal-multiple-sessions'
describe('workbench live terminal interactions', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 检查跨轮复用运行中的终端并从实算结果回答，不覆盖总量回收或自动选用工具。
          'WB-TERMINAL-001-AC7',
          'WB-TERMINAL-001-AC11',
          'WB-TERMINAL-001-AC4',
          'WB-BACKGROUND-001-AC2',
          'WB-BACKGROUND-001-AC3'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['process'],
        description: '混合两种终端并跨轮使用实际 Shell，验证合并入口、页签名称和独立控制。',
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
          const win = process.platform === 'win32'
          const shell = win ? 'powershell -NoProfile' : 'zsh -i'
          const wait = win ? 'Start-Sleep -Seconds 240' : 'sleep 240'
          const calculate = win ? '$v=172*314; Write-Output $v' : 'echo $((172*314))'
          await selectWorkbenchExecutionPermission(page, '完全访问')
          const start = Date.now()
          await sendWorkbenchMessage(
            page,
            '请只启动两个终端，每个等待 1 秒就返回。一个使用 tty=true 执行 ' +
              shell +
              '，另一个使用默认管道执行 ' +
              wait +
              '，用途写为“等待验证”。两个都保留运行，不继续输入或关闭。完成后回复已启动。'
          )
          const first = await waitForWorkbenchAiEvent(runtime, {
            name: 'shells started',
            matches: (e) => e.type === 'run_completed'
          })
          const button = page.getByTestId('workbench-background-terminal')
          await expect.poll(() => button.textContent()).toContain('2')
          await button.click()
          const rows = page.getByTestId('workbench-terminal-menu-row')
          await expect.poll(() => rows.count()).toBe(2)
          const launches = (await collectWorkbenchAiRunEvents(runtime)).flatMap((event) =>
            event.type === 'background_task_updated' && event.task.kind === 'terminal'
              ? [event.task]
              : []
          )
          const shellTask = launches.find((task) => task.tty)
          const pipeTask = launches.find((task) => !task.tty)
          if (!shellTask || !pipeTask) throw new Error('缺少已启动的终端任务')
          const shellTitle = shellTask.description?.trim() || '终端 1'
          const pipeTitle =
            pipeTask.description?.trim() || (shellTask.description?.trim() ? '终端 1' : '终端 2')
          const interactive = rows.filter({
            has: page.getByRole('img', { name: '程序可接收 AI 输入' })
          })
          await expect.poll(() => interactive.count()).toBe(1)
          expect(await interactive.textContent()).toContain(shell)
          expect(await rows.allTextContents()).toEqual(
            expect.arrayContaining([expect.stringContaining('等待验证')])
          )
          await runtime.captureScreenshot({
            name: 'terminal-menu',
            message: '合并入口显示命令用途和实际命令。'
          })
          await interactive.click()
          const output = page.getByTestId('workbench-background-terminal-output')
          await expect.poll(() => output.textContent()).toContain(shell)
          const tab = page.locator('[aria-current="page"]').filter({ hasText: shellTitle })
          await expect.poll(() => tab.textContent()).toBe(shellTitle)
          await expect.poll(() => tab.count()).toBe(1)
          await sendWorkbenchMessage(
            page,
            '现在只在刚打开的交互式 Shell 里使用 terminal_write_stdin 发送 ' +
              calculate +
              ' 和回车，续读并告诉我实际输出的数字。保留两个终端，不创建新终端。'
          )
          await waitForWorkbenchAiEvent(runtime, {
            name: 'shell reused',
            matches: (e) => e.type === 'run_completed' && e.runId !== first.runId
          })
          await expect.poll(() => output.textContent()).toContain('54008')
          expect(await output.textContent()).not.toContain('__ncurator_')
          const events = await collectWorkbenchAiRunEvents(runtime)
          const answer = events.filter((e) => e.type === 'answer_completed').at(-1)?.text || ''
          recordWorkbenchAiEvidence(
            runtime,
            {
              modelName: setup.env.modelName,
              durationMs: Date.now() - start,
              events,
              finalAnswerText: answer
            },
            0.85
          )
          const toggle = page
            .locator(`[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`)
            .last()
          if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
          const link = page
            .locator('button[data-terminal-task-id]')
            .filter({ hasText: '发送终端输入' })
            .last()
          await revealActivityRow(link)
          expect(await link.textContent()).toMatch(/^发送终端输入/)
          await page.getByRole('button', { name: '关闭 ' + shellTitle, exact: true }).click()
          await link.press('Enter')
          await expect.poll(() => tab.count()).toBe(1)
          await expect.poll(() => output.textContent()).toContain('54008')
          const interrupt = page.getByTestId('workbench-background-task-interrupt')
          await interrupt.click()
          await expect.poll(() => tab.count()).toBe(1)
          const stop = page.getByTestId('workbench-background-task-terminate')
          expect(await stop.textContent()).toBe('')
          await stop.click()
          const confirm = page.getByTestId('terminal-confirm-close')
          expect(await confirm.locator('..').textContent()).toContain(
            '结束' + shellTitle + '及其子进程？'
          )
          await runtime.captureScreenshot({
            name: 'terminal-tab-confirm',
            message: '关闭确认与页签同名，左侧保留命令。'
          })
          await confirm.press('Escape')
          await expect.poll(() => confirm.count()).toBe(0)
          const close = async () => {
            await page.getByTestId('workbench-background-task-terminate').click()
            await page.getByTestId('terminal-confirm-close').click()
            await expect
              .poll(() => page.getByTestId('workbench-background-task-status').textContent(), {
                timeout: 10000
              })
              .toBe('已终止')
          }
          await close()
          await expect.poll(() => button.textContent()).toBe('')
          await button.click()
          await expect.poll(() => output.textContent()).toContain(wait)
          await expect
            .poll(() => page.locator('[aria-current="page"]').textContent())
            .toBe(pipeTitle)
          await runtime.captureScreenshot({
            name: 'terminal-tabs',
            message: '关闭进程保留原页签，第二个终端打开独立页签。'
          })
          expect(await interrupt.count()).toBe(0)
          await close()
          await expect.poll(() => button.count()).toBe(0)
          return {
            tools: events.flatMap((e) => (e.type === 'tool_call_started' ? [e.toolName] : [])),
            answer
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.tools.filter((name) => name === 'terminal_run').length === 2 &&
              result.tools.includes('terminal_write_stdin') &&
              result.answer.replaceAll(',', '').includes('54008'),
            {
              name: 'real-terminal-reuse',
              message: '第二轮应复用原来的 PTY 并报告实际输出。',
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
