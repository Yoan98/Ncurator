import net from 'node:net'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AiRunEvent } from '../../../../../src/shared/types'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  revealActivityRow,
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  collectWorkbenchAiRunEvents,
  decideWorkbenchApprovalBatch,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'terminal-background-service-flow'
const PAGE_MARKER = 'NCURATOR_TERMINAL_BACKGROUND_OK'

const bindAndReleasePort = async (requestedPort = 0): Promise<number> =>
  await new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(requestedPort, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address ? address.port : 0
      server.close((error) => (error ? reject(error) : resolve(port)))
    })
  })

const isApprovalRequired = (
  event: AiRunEvent
): event is Extract<AiRunEvent, { type: 'approval_batch_required' }> =>
  event.type === 'approval_batch_required'

describe('workbench terminal e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          'WB-BACKGROUND-001-AC2',
          'WB-BACKGROUND-001-AC3',
          'WB-BACKGROUND-001-AC4',
          // 仅核对手动终止后端口释放且输出可重开，分页、退出码和其他回收入口另验。
          'WB-TERMINAL-001-AC3'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['process'],
        description: '真实 AI 启动持久终端 HTTP 服务、让出控制权并用浏览器验证页面。',
        fixtures: [],
        knowledge: 'none',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const isWindows = process.platform === 'win32'
          const pythonPath = execFileSync(
            isWindows ? 'python' : 'python3',
            ['-c', 'import sys; print(sys.executable)'],
            { encoding: 'utf8', timeout: 10_000 }
          ).trim()
          const quotePath = (value: string): string =>
            "'" + value.replaceAll("'", isWindows ? "''" : "'\\''") + "'"
          const setup = await setupWorkbenchWithTempWorkspace(runtime.page, {
            caseId: CASE_ID
          })
          const port = await bindAndReleasePort()
          await fs.writeFile(
            path.join(setup.workspace.rootPath, 'terminal-service.html'),
            `<!doctype html><title>Terminal service</title><main>${PAGE_MARKER}</main>\n`
          )
          const startedAtMs = Date.now()
          const handledApprovals = new Set<string>()
          const command =
            `${isWindows ? '& ' : ''}${quotePath(pythonPath)} -m http.server ${port}` +
            ` --bind 127.0.0.1 --directory ${quotePath(setup.workspace.rootPath)}`
          await sendWorkbenchMessage(
            runtime.page,
            `请使用 terminal_run 执行 ${command}，不要在命令末尾添加 &。服务开始运行后，用内置浏览器打开 http://127.0.0.1:${port}/terminal-service.html 并确认页面包含 ${PAGE_MARKER}。`
          )

          const deadline = Date.now() + WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
          let events: AiRunEvent[] = []
          for (;;) {
            events = await collectWorkbenchAiRunEvents(runtime)
            const approval = events
              .filter(isApprovalRequired)
              .find((event) => !handledApprovals.has(event.batchId))
            if (approval) {
              handledApprovals.add(approval.batchId)
              await decideWorkbenchApprovalBatch(runtime, runtime.page, {
                event: approval,
                action: 'approve'
              })
              continue
            }
            const failed = events.find((event) => event.type === 'run_failed')
            if (failed?.type === 'run_failed') throw new Error(failed.message)
            if (events.some((event) => event.type === 'run_completed')) break
            if (Date.now() >= deadline) throw new Error('terminal background flow timed out')
            await runtime.page.waitForTimeout(500)
          }

          const terminalEntry = runtime.page.getByTestId('workbench-background-terminal')
          const cursor = terminalEntry.locator('.nc-terminal-icon')
          const animation = () => cursor.evaluate(element => getComputedStyle(element, '::after').animationName)
          await expect.poll(animation).toBe('nc-terminal-blink')
          await runtime.page.emulateMedia({ reducedMotion: 'reduce' })
          await expect.poll(animation).toBe('none')
          await runtime.page.emulateMedia({ reducedMotion: 'no-preference' })
          await terminalEntry.click()
          const output = runtime.page.getByTestId('workbench-background-terminal-output')
          await expect.poll(() => output.textContent()).toContain('http.server')
          await expect.poll(() => output.textContent()).toContain('GET /terminal-service.html')
          expect(await output.textContent()).not.toContain('__ncurator_')
          await runtime.captureScreenshot({
            name: 'background-terminal-running',
            message: '运行中的只读终端与固定底栏。'
          })
          const service = events.find(event =>
            event.type === 'background_task_updated' && event.task.kind === 'terminal' &&
            event.task.messages[0]?.text.includes('http.server')
          )
          if (service?.type !== 'background_task_updated') throw new Error('缺少后台服务终端')
          const tabTitle = service.task.description?.trim() || '终端 1'
          const selectedTab = runtime.page.locator('[aria-current="page"]').filter({ hasText: tabTitle })
          await expect.poll(() => selectedTab.textContent()).toBe(tabTitle)
          await expect.poll(() => selectedTab.count()).toBe(1)
          await runtime.page.getByTestId('workbench-background-task-terminate').press('Enter')
          await runtime.page.getByTestId('terminal-confirm-close').click()
          const taskStatus = runtime.page.getByTestId('workbench-background-task-status')
          await expect.poll(() => taskStatus.textContent(), { timeout: 10_000 }).toBe('已终止')
          await expect.poll(() => terminalEntry.count()).toBe(0)
          await expect.poll(() => bindAndReleasePort(port), { timeout: 4000 }).toBe(port)
          const terminal = events.find(event => event.type === 'terminal_command_yielded')
          if (!terminal) throw new Error('找不到终端退出前的执行 ID')
          const notice = runtime.page.getByText(
            '用户已终止终端任务（terminalId=' + terminal.terminalId + '）。',
            { exact: true }
          )
          await expect.poll(() => selectedTab.count()).toBe(1)
          await expect.poll(() => output.textContent()).toContain('GET /terminal-service.html')
          expect(await notice.count()).toBe(0)
          await runtime.page.getByRole('button', { name: '关闭 ' + tabTitle, exact: true }).click()
          await expect.poll(() => selectedTab.count()).toBe(0)
          const receipt = runtime.page.getByTestId(workbenchSelectors.taskReceipt)
          const toggle = runtime.page
            .locator(`[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`)
            .first()
          await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('false')
          expect(await receipt.count()).toBe(0)
          await toggle.click()
          await expect.poll(() => receipt.count()).toBe(1)
          expect(await receipt.getAttribute('data-task-id')).toBe(terminal.terminalId)
          expect(await receipt.textContent()).toContain('http.server')
          expect(await receipt.textContent()).not.toContain('已终止')
          expect(await receipt.evaluate((el) => el.closest('details')?.querySelector('summary')?.textContent)).toBe('已终止 1 条终端命令')
          expect(await receipt.textContent()).not.toContain(terminal.terminalId)
          const terminatedIcon = '[data-process-icon-kind="terminal"]'
          expect(await receipt.locator(terminatedIcon).count()).toBe(1)
          await revealActivityRow(receipt)
          expect(await receipt.getByRole('button').count()).toBe(1)
          await runtime.captureScreenshot({
            name: 'background-terminal-terminated',
            message: '手动终止只在标题显示，回传行保留命令和常规图标。'
          })
          const commandLabel = receipt.locator('.nc-activity-label')
          expect(await commandLabel.evaluate((label) => {
            const style = getComputedStyle(label)
            return label.clientWidth > 0 && label.closest('button')!.clientHeight === 22 &&
              style.textOverflow === 'ellipsis' && style.whiteSpace === 'nowrap'
          })).toBe(true)
          await receipt.getByRole('button').focus()
          const tooltip = runtime.page.locator('[data-testid="task-process-tooltip"]:visible')
          await tooltip.waitFor({ state: 'visible' })
          expect(await tooltip.textContent()).toBe('你已手动终止此终端')
          await runtime.captureScreenshot({
            name: 'background-terminal-termination-tooltip',
            message: '终端回传提示仅说明用户手动终止。'
          })
          await receipt.getByRole('button').press('Enter')
          await tooltip.waitFor({ state: 'hidden' })
          await expect.poll(() => output.textContent()).toContain('GET /terminal-service.html')
          await toggle.click()
          expect(await receipt.count()).toBe(0)
          expect(await selectedTab.count()).toBe(1)
          await runtime.page.getByRole('button', { name: '关闭 ' + tabTitle, exact: true }).click()
          await toggle.click()
          expect(await receipt.count()).toBe(1)
          const commandLink = runtime.page.locator(`[data-terminal-task-id="${terminal.terminalId}"]`).filter({ hasText: '执行命令' }).first()
          await revealActivityRow(commandLink)
          expect(await commandLink.textContent()).toMatch(/^执行命令.*http\.server/)
          await commandLink.hover()
          expect(
            await commandLink
              .locator('.nc-activity-label')
              .evaluate((el) => getComputedStyle(el).textDecorationLine)
          ).toBe('underline')
          await commandLink.press('Enter')
          await expect.poll(() => selectedTab.count()).toBe(1)
          await expect.poll(() => taskStatus.textContent()).toBe('已终止')
          await expect.poll(() => output.textContent()).toContain('GET /terminal-service.html')
          expect(await notice.count()).toBe(0)

          const finalAnswerText =
            events
              .filter(
                (event): event is Extract<AiRunEvent, { type: 'answer_completed' }> =>
                  event.type === 'answer_completed'
              )
              .at(-1)?.text || ''
          recordWorkbenchAiEvidence(
            runtime,
            {
              modelName: setup.env.modelName,
              durationMs: Date.now() - startedAtMs,
              events,
              finalAnswerText
            },
            0.85
          )
          return {
            eventTypes: events.map((event) => event.type),
            openedServicePage: events.some((event) => {
              if (event.type !== 'browser_command_result' || event.data.error) return false
              const { page } = event.data
              return (
                !!page &&
                typeof page === 'object' &&
                !Array.isArray(page) &&
                page.url === `http://127.0.0.1:${port}/terminal-service.html`
              )
            }),
            toolNames: events
              .filter(
                (event): event is Extract<AiRunEvent, { type: 'tool_call_started' }> =>
                  event.type === 'tool_call_started'
              )
              .map((event) => event.toolName),
            finalAnswerText
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.eventTypes.includes('terminal_command_yielded') &&
              result.toolNames.includes('terminal_run') &&
              result.openedServicePage &&
              result.finalAnswerText.includes(PAGE_MARKER),
            {
              name: 'workbench-real-persistent-terminal-service-flow',
              message: '真实 AI 应通过终端启动服务、让出控制权并使用浏览器验证页面。',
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
