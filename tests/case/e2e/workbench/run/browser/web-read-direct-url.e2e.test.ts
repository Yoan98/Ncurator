import { describe, expect, it } from 'vitest'
import http from 'node:http'
import { randomUUID } from 'node:crypto'
import type { AiRunEvent, JsonValue } from '../../../../../../src/shared/types'
import { runE2ECase, type E2ETestRuntime } from '../../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  assertWorkbenchLocalSearchResultsPanelHidden,
  getWorkbenchPrefixLocator,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForAntMessageText,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'web-read-direct-url'

async function checkSourceLink(runtime: E2ETestRuntime, url: string, code: string): Promise<void> {
  const { page } = runtime
  const answer = getWorkbenchPrefixLocator(
    page,
    workbenchSelectors.assistantFinalAnswerPrefix
  ).last()
  const source = `a[data-ref-resource-type="web"][href="${url}"]`
  const row = answer
    .locator('table tbody tr')
    .filter({ has: page.locator(source) })
    .first()
  expect(await row.getByRole('cell').first().innerText({ timeout: 10_000 })).toContain(code)
  const link = row.locator(source).first()
  const menu = page.getByRole('menu', { name: '链接操作' })
  const tabs = page.locator(`[data-testid^="${workbenchSelectors.resourceTabPrefix}-browser-"]`)
  const showMenu = async () => {
    await link.click({ button: 'right', timeout: 10_000 })
    await menu.waitFor({ state: 'visible', timeout: 3_000 })
  }

  await showMenu()
  expect(await menu.getByRole('menuitem').allTextContents()).toEqual([
    '在新标签页打开',
    '用默认浏览器打开',
    '复制链接'
  ])
  await page.keyboard.press('Escape')
  await menu.waitFor({ state: 'hidden' })
  await showMenu()
  await answer.getByRole('columnheader').first().click()
  await menu.waitFor({ state: 'hidden' })
  expect(await tabs.count()).toBe(0)

  await link.click()
  await tabs.first().getByText('网页读取测试资料').waitFor({ state: 'visible' })
  await link.click()
  await showMenu()
  expect(await tabs.count()).toBe(1)
  const bounds = await menu.boundingBox()
  const panel = await page.getByTestId(workbenchSelectors.browserPanel).boundingBox()
  expect(bounds && panel && bounds.x >= 0 && bounds.x + bounds.width <= panel.x).toBe(true)
  await runtime.captureScreenshot({
    name: 'chat-link-menu',
    message: '表格链接菜单与右侧原生网页边界'
  })
  await menu.getByRole('menuitem', { name: '在新标签页打开' }).click()
  await tabs.nth(1).locator('[aria-current="page"]').getByText('网页读取测试资料').waitFor()
  expect(await tabs.count()).toBe(2)
  for (const tab of await tabs.all()) {
    const tabId = (await tab.getAttribute('data-testid'))?.split('-browser-').at(-1)
    if (!tabId) throw new Error('missing browser tab ID')
    expect(
      await page.evaluate(
        async (id) => (await window.api.browserPanelStateGet({ tabId: id })).state?.url,
        tabId
      )
    ).toBe(url)
  }

  await showMenu()
  await page.keyboard.press('ArrowUp')
  await page.keyboard.press('Enter')
  await waitForAntMessageText(page, '已复制', 5_000)
  const copied = await runtime.electronApp.evaluate(
    async ({ clipboard }, expected) => (await clipboard.readText()) === expected,
    url
  )
  expect(copied).toBe(true)
  expect(await tabs.count()).toBe(2)

  await showMenu()
  await menu.getByRole('menuitem', { name: '用默认浏览器打开' }).click()
  await menu.waitFor({ state: 'hidden' })
  expect(
    (await runtime.collectSignals()).ipcInvokeEntries.some(
      (entry) => entry.name === 'openExternal' && entry.payload === url
    )
  ).toBe(true)
  expect(await tabs.count()).toBe(2)
}

const isObjectRecord = (value: JsonValue | undefined): value is Record<string, JsonValue> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const readWebSearchInput = (
  event: Extract<AiRunEvent, { type: 'tool_call_started' }>,
  key: 'url'
): string => {
  const input = event.input as JsonValue
  if (!isObjectRecord(input)) return ''
  const value = input[key]
  return typeof value === 'string' ? value : ''
}

describe('workbench run e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        // 直接链接返回校验码，主张只到正文读取成功，失败与超时另验。
        requirement: 'WB-CORE-007',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['browser'],
        description: '真实 AI 读取用户直接给出的 URL 正文，并从网页正文中回答唯一口令。',
        fixtures: [],
        serviceMode: 'real',
        execution: 'exclusive',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const webReadCode = `WEB_READ_${randomUUID()}`
          let bodyRequests = 0
          const server = http.createServer((request, response) => {
            response.setHeader('cache-control', 'no-store')
            if (request.url === '/body') {
              bodyRequests += 1
              response.setHeader('content-type', 'application/json; charset=utf-8')
              response.end(
                JSON.stringify({
                  title: '网页读取测试资料',
                  paragraphs: [
                    `本页的任务口令：${webReadCode}。`,
                    ...Array.from(
                      { length: 8 },
                      () =>
                        '这是一份需要执行网页脚本后才能读取的公开测试资料。浏览器请求正文接口后，将文章段落展示在页面中，供网页读取工具提取。'
                    )
                  ]
                })
              )
              return
            }
            response.setHeader('content-type', 'text/html; charset=utf-8')
            response.end(`<!doctype html><html><head><title>网页读取测试资料</title></head>
              <body><main id="facts"></main><script>
              fetch('/body').then(response => response.json()).then(data => {
                const article = document.createElement('article');
                const heading = document.createElement('h1');
                heading.textContent = data.title;
                article.append(heading);
                for (const text of data.paragraphs) {
                  const paragraph = document.createElement('p');
                  paragraph.textContent = text;
                  article.append(paragraph);
                }
                document.querySelector('#facts').append(article);
              });
              </script></body></html>`)
          })
          await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
          const address = server.address()
          if (!address || typeof address === 'string')
            throw new Error('missing test server address')
          const url = `http://127.0.0.1:${address.port}/`
          runtime.registerResource({
            name: 'web-read-http-server',
            phase: 'before-app-close',
            dispose: async () => {
              server.closeAllConnections()
              await new Promise<void>((resolve) => server.close(() => resolve()))
            }
          })
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID
          })
          const sourceUrl = `${url}?q=a%26b%23c#source`
          const startedAtMs = Date.now()
          await sendWorkbenchMessage(
            page,
            `请读取这个网页 URL 的正文，并告诉我页面里的任务口令：${url}。请使用网页读取工具，不要使用浏览器点击操作。` +
              `回答用两列表格，左列填口令，右列原样放这个 Markdown 来源链接 [查看来源](${sourceUrl})。`
          )
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            startedAtMs,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, evidence, 0.85)

          const toolStarts = evidence.events.filter(
            (event): event is Extract<AiRunEvent, { type: 'tool_call_started' }> =>
              event.type === 'tool_call_started'
          )
          const crawlStarts = toolStarts.filter((event) => event.toolName === 'web_fetch')
          const browserUseStarts = evidence.events.filter(
            (event) =>
              event.type === 'browser_command_result' || event.type === 'browser_panel_opened'
          )
          const crawlResults = evidence.events.filter(
            (event): event is Extract<AiRunEvent, { type: 'tool_call_result' }> =>
              event.type === 'tool_call_result' && event.toolName === 'web_fetch'
          )
          const fetchCallIds = new Set(
            crawlStarts
              .filter((event) => readWebSearchInput(event, 'url') === url)
              .map((event) => event.toolCallId)
          )

          const requestsDuringRun = bodyRequests
          // 只验证最终回答的 Markdown 网页链接，文件与图片分支另验。
          await assertWorkbenchLocalSearchResultsPanelHidden(page)
          await checkSourceLink(runtime, sourceUrl, webReadCode)
          return {
            finalAnswerText: evidence.finalAnswerText,
            eventTypes: evidence.events.map((event) => event.type),
            crawlUrls: crawlStarts.map((event) => readWebSearchInput(event, 'url')),
            usedBrowserUse: browserUseStarts.length > 0,
            crawlOk: crawlResults.some(
              (event) =>
                fetchCallIds.has(event.toolCallId) &&
                event.result?.ok === true &&
                isObjectRecord(event.result.data) &&
                typeof event.result.data.markdown === 'string' &&
                event.result.data.markdown.includes(webReadCode)
            ),
            bodyRequests: requestsDuringRun,
            crawlErrors: crawlResults.map((event) => event.error || '').filter(Boolean)
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.eventTypes.includes('run_completed') &&
              result.crawlUrls.length > 0 &&
              result.crawlOk &&
              result.bodyRequests > 0 &&
              !result.usedBrowserUse &&
              result.finalAnswerText.length > 0,
            {
              name: 'workbench-web-read-direct-url',
              message:
                '真实 e2e 应对用户直接提供的 URL 使用 web_fetch 读取正文，并回答网页里的唯一口令。',
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
          await assertWorkbenchLocalSearchResultsPanelHidden(runtime.page)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
