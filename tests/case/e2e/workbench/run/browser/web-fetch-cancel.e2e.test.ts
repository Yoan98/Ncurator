import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  startLocalChat,
  disableHostNotifications,
  runLocalTerminalTask
} from '../../../../../harness/e2e/localChat'
import {
  collectWorkbenchAiRunEvents,
  collectWorkbenchLlmIoRecords,
  createTemporaryWorkbenchWorkspace,
  startLocalWorkbenchHttpServer,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('web-fetch-cancel', async () => {
  await runE2ECase({
    caseId: 'web-fetch-cancel',
    domain: 'workbench',
    suite: 'run',
    groups: ['browser'],
    // Cancellation after a returned result. Missing tool results and process crashes are separate paths.
    requirement: 'WB-COMPOSER-006',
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
      // Keep the next model request open without sending its first token.
      expect(chat.waiting()).toBe(1)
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

it('browser-same-url-tabs', async () => {
  await runE2ECase({
    caseId: 'browser-same-url-tabs',
    domain: 'workbench',
    suite: 'run',
    groups: ['browser'],
    requirement: 'WB-COMPOSER-006',
    description: '两个标签打开相同地址，轮流指定其中一个导航，另一个保持原页。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason:
      '本机模型给出浏览器命令，网页仅在回环地址提供。终端、浏览器和标签切换使用实际应用，不评估模型选页能力。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const web = await startLocalWorkbenchHttpServer('<!doctype html><title>项目记录</title>')
      runtime.registerResource({
        name: 'local-page',
        phase: 'before-app-close',
        dispose: web.close
      })
      const { rootPath } = await createTemporaryWorkbenchWorkspace('browser-same-url-tabs')
      const open = 'ncurator-browser open ' + web.url
      const { chat, result, runCommand } = await runLocalTerminalTask(runtime, rootPath, {
        message: '分别在两个标签中打开 ' + web.url + '，轮流切换各自的项目记录。',
        command: open,
        maxWaitSeconds: 15
      })
      const navigate = async (url: string, tabId?: string) => {
        const fromIndex = (await collectWorkbenchAiRunEvents(runtime)).length
        const command = 'ncurator-browser open ' + url + (tabId ? ' --tab ' + tabId : '')
        const response = await runCommand(command, 15)
        expect(response).toMatchObject({ ok: true, data: { exitCode: 0 } })
        return readNavigation(fromIndex, url)
      }
      async function readNavigation(fromIndex: number, url: string) {
        const event = await waitForWorkbenchAiEvent(runtime, {
          fromIndex,
          name: '浏览器导航回执',
          timeoutMs: 5000,
          matches: (e) => e.type === 'browser_command_result'
        })
        if (event.type !== 'browser_command_result' || typeof event.data.tabId !== 'string')
          throw Error('未取得浏览器标签编号')
        expect(event.data).toMatchObject({ action: 'navigate', page: { url } })
        expect(event.data.tabId).toMatch(/^[a-zA-Z0-9_-]+$/)
        return event.data.tabId
      }

      expect(result).toMatchObject({ ok: true, data: { exitCode: 0 } })
      const first = await readNavigation(0, web.url)
      const second = await navigate(web.url)
      expect(second).not.toBe(first)
      const address = page
        .getByTestId(workbenchSelectors.browserPanel)
        .getByRole('textbox', { name: /浏览器地址/ })
      const checkPage = async (id: string, expected: string) => {
        await page.getByTestId(workbenchSelectors.resourceTabPrefix + '-browser-' + id).click()
        await expect.poll(() => address.inputValue()).toBe(expected)
      }
      // Leave the other tab in front before each targeted navigation.
      for (const [target, other] of [
        [first, second],
        [second, first]
      ]) {
        await checkPage(target, web.url)
        await checkPage(other, web.url)
        const changed = web.url + '/record/' + (target === first ? 'one' : 'two')
        expect(await navigate(changed, target)).toBe(target)
        await checkPage(target, changed)
        await checkPage(other, web.url)
        if (target === first) expect(await navigate(web.url, first)).toBe(first)
      }
      chat.reply('两个标签核对完毕')
      await page.getByText('两个标签核对完毕', { exact: true }).first().waitFor({ timeout: 8000 })
      return page
        .locator(`[data-testid^="${workbenchSelectors.resourceTabPrefix}-browser-"]`)
        .count()
    },
    assert: async (count) => {
      expect(count).toBe(2)
    }
  })
}, 95000)
