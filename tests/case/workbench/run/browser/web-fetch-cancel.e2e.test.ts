import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { startLocalChat, disableHostNotifications } from '../../../../harness/e2e/localChat'
import {
  collectWorkbenchAiRunEvents,
  collectWorkbenchLlmIoRecords,
  startLocalWorkbenchHttpServer,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent
} from '../../../../harness/e2e/workbench'

it('web-fetch-cancel', async () => {
  await runE2ECase({
    caseId: 'web-fetch-cancel',
    domain: 'workbench',
    suite: 'run',
    groups: ['browser'],
    // Cancellation after a returned result. Missing tool results and process crashes are separate paths.
    acceptance: ['WB-CORE-007-AC5', 'WB-COMPOSER-017-AC5', 'WB-COMPOSER-017-AC6'],
    description: '后台读取不弹窗，补发后取消，下一轮仍保留已返回的网页内容且不重复调用。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '本机服务提供固定网页与模型调用顺序，桌面实际抓取、排队和取消。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page, electronApp } = runtime
      const marker = 'ORANGE-4071'
      const web = await startLocalWorkbenchHttpServer(
        '<!doctype html><title>项目记录</title><main><article><h1>项目资料</h1><p>本次交付项目的唯一编号是 ' +
          marker +
          '，仅在网页正文提供。</p>' +
          Array.from(
            { length: 12 },
            (_, i) =>
              '<p>第' +
              (i + 1) +
              '组验收记录。负责人已提交离线归档文件，项目提交后需要保留本轮结果，以便日后核对时间、地址及负责人。</p>'
          ).join('') +
          '</article></main>'
      )
      runtime.registerResource({
        name: 'local-page',
        phase: 'before-app-close',
        dispose: web.close
      })
      const chat = await startLocalChat(runtime, '网页伙伴')
      const visible = await electronApp.evaluateHandle(({ app }) => {
        let shown = 0
        app.on('browser-window-created', (_, win) => {
          if (win.isVisible()) shown++
          win.on('show', () => shown++)
        })
        return () => shown
      })
      chat.reply({ tool: 'web_fetch', args: { url: web.url } })
      await sendWorkbenchMessage(page, '查阅 ' + web.url)
      const fetched = await waitForWorkbenchAiEvent(runtime, {
        name: '后台抓取',
        timeoutMs: 15000,
        matches: (e) => e.type === 'tool_call_result' && e.toolName === 'web_fetch'
      })
      if (fetched.type !== 'tool_call_result') throw Error('未取得抓取结果')
      expect(fetched.result?.ok).toBe(true)
      expect(JSON.stringify(fetched.result?.data)).toContain(marker)
      await expect.poll(chat.waiting).toBe(1)
      expect(await visible.evaluate((read) => read())).toBe(0)
      const extra = '补发的核对要求'
      await sendWorkbenchMessage(page, extra)
      const bubble = page.locator('[data-message-id]').filter({ hasText: extra }).last()
      await expect
        .poll(() => bubble.getAttribute('data-message-pending', { timeout: 2000 }))
        .toBe('true')
      await page.getByRole('button', { name: '终止本次运行', exact: true }).click({ timeout: 3000 })
      await waitForWorkbenchAiEvent(runtime, {
        name: '取消完成',
        timeoutMs: 5000,
        matches: (e) => e.type === 'run_cancelled'
      })
      await expect.poll(chat.waiting).toBe(0)
      await expect
        .poll(() => bubble.getAttribute('data-message-pending', { timeout: 2000 }))
        .not.toBe('true')
      expect(await bubble.isVisible()).toBe(true)
      chat.reply('已继续核对')
      await sendWorkbenchMessage(page, '现在继续')
      await page.getByText('已继续核对', { exact: true }).first().waitFor({ timeout: 8000 })
      const last = (await collectWorkbenchLlmIoRecords(runtime)).at(-1)
      expect(last?.user).toContain(extra)
      expect(last?.user).toContain(marker)
      const events = await collectWorkbenchAiRunEvents(runtime)
      return {
        reads: events.filter((e) => e.type === 'tool_call_started' && e.toolName === 'web_fetch')
          .length,
        runs: events.filter((e) => e.type === 'run_started').map((e) => e.input)
      }
    },
    assert: async (result) => {
      expect(result.reads).toBe(1)
      expect(result.runs).toEqual([expect.stringContaining('查阅'), '现在继续'])
    }
  })
}, 60000)
