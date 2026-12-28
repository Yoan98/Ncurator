import { renderWebSearchModelResult } from '../../../../src/main/services/ai/human/shared/modelToolResultRenderers'
import { renderBrowserUseModelResult } from '../../../../src/main/services/ai/human/shared/modelToolResultRenderers'
import { renderBrowserUseModelError } from '../../../../src/main/services/ai/human/shared/modelToolResultRenderers'
import { describe, expect } from 'vitest'
import { it } from 'vitest'
import type { AiRunContext, BrowserUseRunRequest } from '../../../../src/main/services/ai/types'
import type { JsonObject } from '../../../../src/shared/types'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { createServer } from 'node:http'
import { once } from 'node:events'
import {
  executeBrowserCommand,
  handleBrowserCommand
} from '../../../../src/main/services/browser/engine/host'
import { EngineTask } from '../../../../src/main/services/ai/run/AiRunResourceManager'
import { BackgroundTasks } from '../../../../src/main/services/ai/run/BackgroundTasks'
import {
  parseBrowserCommand,
  browserHelp
} from '../../../../src/main/services/browser/engine/command'
import { webToolFamily } from '../../../../src/main/services/ai/human/tools/web'

const createUnitWebTools = (
  input: Pick<AiRunContext, 'webCrawlerService' | 'browserUseService'> & {
    partnerId?: string
    modelName?: string
  }
) => {
  const ctx: Partial<AiRunContext> = {
    ...input,
    partnerId: input.partnerId || 'unit-partner',
    engineTask: new EngineTask('unit-run', new BackgroundTasks(), input.partnerId || 'unit-partner'),
    runId: 'unit-run',
    checkCancelled: () => {},
    sendEvent: () => {},
    getLlmConfig: async () => ({
      id: 'unit-model',
      name: 'Unit model',
      providerKind: 'openai-compatible',
      base_url: 'https://example.com/v1',
      model_name: 'unit-model',
      api_key: 'test-key'
    })
  }
  const tools = webToolFamily.buildTools({
    ctx: ctx as AiRunContext,
    runId: 'unit-run',
    partnerId: 'unit-partner',
    taskId: 'unit-task',
    cache: createHumanRuntimeCache()
  })
  return {
    ctx: ctx as AiRunContext,
    browser: async <T = JsonObject>(...argv: string[]) =>
      (await executeBrowserCommand(ctx as AiRunContext, argv)) as T,
    invoke: async <T>(name: string, input: JsonObject): Promise<T> => {
      const tool = tools.find((item) => item.name === name)
      if (!tool) throw new Error('tool missing: ' + name)
      return (await tool.invoke(input)) as T
    }
  }
}

type WebSearchSearchPayload = {
  query: string
  results: Array<{ rank: number; title: string; url: string; snippet?: string }>
}

describe('web tool adapter contracts', () => {
  it('web-search-returns-serp-by-search-type', async () => {
    const result = await (async () => {
      const harness = createUnitWebTools({
        webCrawlerService: {
          async search(input) {
            return {
              query: input.query,
              results: [
                {
                  rank: 1,
                  title: 'DeepSeek 510亿A轮融资全解析',
                  url: 'https://example.com/deepseek-funding',
                  snippet: 'DeepSeek 完成首轮外部融资 510 亿元。'
                },
                {
                  rank: 2,
                  title: 'DeepSeek 融资详情',
                  url: 'https://example.com/deepseek-details',
                  snippet: '融资细节。'
                }
              ],
              raw: {
                query: input.query,
                results: []
              }
            }
          },
          async crawl() {
            throw new Error('crawl should not be called for type=search')
          },
          async close() {
            return
          }
        }
      })
      return await harness.invoke<WebSearchSearchPayload>('web_search', {
        query: '最近 DeepSeek 融资情况'
      })
    })()

    expect(
      result.query === '最近 DeepSeek 融资情况' &&
        result.results.length === 2 &&
        result.results[0]?.url === 'https://example.com/deepseek-funding' &&
        result.results[0]?.snippet?.includes('510 亿元') &&
        !('markdown' in result)
    ).toBeTruthy()
  })
  it('browser-use-navigate-returns-tab-for-follow-up', async () => {
    const result = await (async () => {
      const runTabIds: string[] = []
      let createTabCount = 0
      const harness = createUnitWebTools({
        partnerId: 'browser-tab-binding-session',
        modelName: 'browser-tab-binding-test',
        browserUseService: {
          async createTab() {
            createTabCount += 1
            return { id: 'automation-tab-a' }
          },
          async ensureAutomationTab() {
            return { id: 'should-not-use' }
          },
          getActiveTabId() {
            return 'automation-tab-a'
          },
          listTabs() {
            return [{ id: 'automation-tab-a', title: 'Task', url: 'https://example.com/task' }]
          },
          async navigate() {
            return
          },
          async run(input) {
            if (input.action === 'list_tabs') {
              return {
                action: 'list_tabs',
                tabs: [
                  {
                    tabId: 'automation-tab-a',
                    title: 'Task',
                    url: 'https://example.com/task',
                    active: true
                  }
                ],
                result: null
              }
            }
            if (input.action === 'navigate') {
              const tabId = input.tabId || 'automation-tab-a'
              runTabIds.push(tabId)
              return {
                action: 'navigate',
                tabId,
                page: { url: 'https://example.com/task' },
                result: null
              }
            }
            runTabIds.push(input.tabId)
            if (input.action === 'extract') {
              return {
                action: 'extract',
                tabId: input.tabId,
                page: { url: 'https://example.com/task' },
                result: { extracted: 'done' }
              }
            }
            if (input.action === 'observe') {
              return {
                action: 'observe',
                tabId: input.tabId,
                page: { url: 'https://example.com/task' },
                result: { pageVersion: 'v1', actions: [] }
              }
            }
            if (input.action === 'act') {
              return {
                action: 'act',
                tabId: input.tabId,
                page: { url: 'https://example.com/task' },
                result: {
                  success: true,
                  message: 'done',
                  actionDescription: input.stagehandAction.description,
                  executed: {
                    actionId: input.actionId,
                    ...input.stagehandAction
                  }
                }
              }
            }
            if (input.action === 'screenshot') {
              return {
                action: 'screenshot',
                tabId: input.tabId,
                page: { url: 'https://example.com/task' },
                result: { path: input.screenshotPath }
              }
            }
            return {
              action: 'scroll',
              tabId: input.tabId,
              page: { url: 'https://example.com/task' },
              result: { message: 'Scrolled 80% down', scrolledPixels: 600 }
            }
          }
        }
      })
      const first = await harness.browser<{
        action: string
        tabId: string
        page: { url: string }
      }>('open', 'https://example.com/task')
      const second = await harness.browser<{
        action: string
        tabId: string
        content: string
      }>('extract', first.tabId, '读取结果')
      return { first, second, createTabCount, runTabIds }
    })()

    expect(
      result.first.tabId === 'automation-tab-a' &&
        result.second.tabId === 'automation-tab-a' &&
        result.createTabCount === 0 &&
        result.runTabIds.length === 2 &&
        result.runTabIds.every((tabId) => tabId === 'automation-tab-a')
    ).toBeTruthy()
  })
  it('browser-use-act-text-and-instruction-contract', async () => {
    const result = await (async () => {
      const capturedRuns: BrowserUseRunRequest[] = []
      const harness = createUnitWebTools({
        partnerId: 'browser-act-session',
        modelName: 'browser-act-test',
        browserUseService: {
          async createTab() {
            return { id: 'tab-act' }
          },
          async ensureAutomationTab() {
            return { id: 'tab-act' }
          },
          getActiveTabId() {
            return 'tab-act'
          },
          listTabs() {
            return [{ id: 'tab-act', title: 'Act Test', url: 'https://example.com/form' }]
          },
          async navigate() {
            return
          },
          async run(input) {
            capturedRuns.push(input)
            if (input.action === 'observe') {
              return {
                action: 'observe',
                tabId: input.tabId,
                page: { url: 'https://example.com/form' },
                result: {
                  pageVersion: 'v1',
                  actions: [
                    {
                      description: 'Input feedback note',
                      method: 'fill',
                      arguments: [],
                      selector: '#note-input'
                    },
                    {
                      description: 'Click submit button',
                      method: 'click',
                      arguments: [],
                      selector: '#submit-btn'
                    }
                  ]
                }
              }
            }
            if (input.action === 'act') {
              return {
                action: 'act',
                tabId: input.tabId,
                page: { url: 'https://example.com/form' },
                result: {
                  success: true,
                  message: 'action performed',
                  actionDescription: input.stagehandAction.description,
                  executed: {
                    actionId: input.actionId,
                    ...input.stagehandAction
                  }
                }
              }
            }
            if (input.action === 'act_instruction') {
              return {
                action: 'act_instruction',
                tabId: input.tabId,
                page: { url: 'https://example.com/form' },
                result: {
                  success: true,
                  message: `Instruction performed: ${input.instruction}`,
                  actionDescription: input.instruction
                }
              }
            }
            if (input.action === 'scroll')
              return {
                action: 'scroll',
                tabId: input.tabId,
                page: { url: 'https://example.com/form' },
                result: { message: '已滚动', scrolledPixels: 100 }
              }
            if (input.action === 'navigate')
              return {
                action: 'navigate',
                tabId: input.tabId || 'new',
                page: { url: input.url },
                result: null
              }
            throw new Error(`Unhandled action: ${input.action}`)
          }
        }
      })

      // 1. observe 得到 actionId
      const observeResult = await harness.browser<{
        action: string
        tabId: string
        actions: Array<{ actionId: string; method: string; description: string }>
      }>('observe', 'tab-act', '寻找表单')
      const fillCandidate = observeResult.actions.find((item) => item.method === 'fill')
      const clickCandidate = observeResult.actions.find((item) => item.method === 'click')
      if (!fillCandidate || !clickCandidate) {
        throw new Error('observe candidates not found')
      }

      const other = await harness.browser<typeof observeResult>('observe', 'tab-other', '寻找表单')
      await expect(
        harness.browser('act', '--tab', 'tab-other', '--action-id', clickCandidate.actionId)
      ).rejects.toThrow()
      expect(
        (
          await executeBrowserCommand({
            ...harness.ctx,
            runId: 'other',
            engineTask: new EngineTask('other', new BackgroundTasks(), harness.ctx.partnerId, 'unit-run')
          }, [
            'act',
            '--action-id',
            clickCandidate.actionId
          ])
        ).error
      ).toContain('过期')
      const invalid = await harness.browser<{ error: string }>(
        'act',
        '--action-id',
        clickCandidate.actionId,
        '--text',
        '非法输入'
      )
      expect(invalid.error).toContain('本次未执行')
      const continuation = { ...harness.ctx, runId: 'continued' }
      const fillActResult = await executeBrowserCommand(continuation, [
        'act', '--action-id', fillCandidate.actionId, '--text', '我的长篇输入内容'
      ])
      expect(capturedRuns.filter((call) => call.action === 'act')).toHaveLength(1)
      expect(capturedRuns.at(-1)).toMatchObject({ runId: 'unit-run', pageVersion: 'v1' })
      expect((await harness.browser('act', '--action-id', fillCandidate.actionId)).error).toContain('过期')
      const click = await harness.browser<{ action: string }>(
        'act',
        '--action-id',
        clickCandidate.actionId
      )
      expect(click.action).toBe('act')
      await harness.browser('observe', 'tab-other', '刷新目标')
      const expired = await harness.browser<{ error: string }>(
        'act',
        '--action-id',
        other.actions[0].actionId
      )
      expect(expired.error).toContain('过期')
      const stale = await harness.browser<{ error: string }>(
        'act',
        '--action-id',
        clickCandidate.actionId
      )
      expect(stale.error).toContain('过期')

      const instructionResult = await harness.browser<{
        action: string
        message: string
        actionDescription: string
      }>('act', '--tab', 'tab-act', '--instruction', '点击左上角主页')

      const observe = () => harness.browser<typeof observeResult>('observe', 'tab-act', '控件')
      const [earlier, latest] = await Promise.all([observe(), observe()])
      const expectExpired = async (id: string) => {
        const result = await harness.browser('act', '--action-id', id)
        expect(result.error).toContain('过期')
      }
      await expectExpired(earlier.actions[0].actionId)
      await harness.browser('scroll', 'tab-act')
      await expectExpired(latest.actions[0].actionId)
      const beforeNavigation = await observe()
      await harness.browser('open', 'https://example.com/next', '--tab', 'tab-act')
      await expectExpired(beforeNavigation.actions[0].actionId)
      expect(capturedRuns.filter((call) => call.action === 'act')).toHaveLength(2)
      await harness.ctx.engineTask.close()
      await expect(harness.browser('tabs')).rejects.toThrow()
      return {
        observeResult,
        fillActResult,
        instructionResult,
        capturedRuns
      }
    })()

    const fillRun = result.capturedRuns.find(
      (run): run is Extract<BrowserUseRunRequest, { action: 'act' }> =>
        run.action === 'act' && run.stagehandAction.method === 'fill'
    )
    const clickRun = result.capturedRuns.find(
      (run): run is Extract<BrowserUseRunRequest, { action: 'act' }> =>
        run.action === 'act' && run.stagehandAction.method === 'click'
    )
    const instructionRun = result.capturedRuns.find((run) => run.action === 'act_instruction')

    expect(fillRun).toMatchObject({
      tabId: 'tab-act',
      ownerId: 'browser-act-session',
      pageVersion: 'v1',
      stagehandAction: { arguments: ['我的长篇输入内容'] }
    })
    expect(clickRun).toMatchObject({
      tabId: 'tab-act',
      ownerId: 'browser-act-session',
      stagehandAction: { arguments: [] }
    })
    expect(instructionRun).toMatchObject({ instruction: '点击左上角主页' })
    expect(result.fillActResult).toMatchObject({ executed: { arguments: ['我的长篇输入内容'] } })
    expect(result.instructionResult.action).toBe('act_instruction')
  })
})

describe('tool result data fidelity', () => {
  it('preserves web_search search results data', () => {
    const rendered = renderWebSearchModelResult({
      toolName: 'web_search',
      args: { query: 'DeepSeek funding' },
      data: {
        query: 'DeepSeek funding',
        results: [
          {
            rank: 1,
            title: 'Funding news',
            url: 'https://example.com/news',
            snippet: 'Raised 510 billion yuan.'
          }
        ]
      }
    })

    expect(rendered).toContain('DeepSeek funding')
    expect(rendered).toContain('Funding news')
    expect(rendered).toContain('Raised 510 billion yuan.')
  })

  it('preserves web_fetch results with untrusted markdown data', () => {
    const rendered = renderWebSearchModelResult({
      toolName: 'web_fetch',
      args: { url: 'https://example.com/news' },
      data: {
        requestedUrl: 'https://example.com/news',
        finalUrl: 'https://example.com/news',
        title: 'Funding news',
        markdown: '# Funding\n\nRaised 510 billion yuan.',
        links: []
      }
    })

    expect(rendered).toContain('# Funding')
    expect(rendered).toContain('510 billion yuan')
    expect(rendered).not.toContain('链接预览')
  })

  it('keeps link titles, descriptions and bare URLs under the untrusted web notice', () => {
    const rendered = renderWebSearchModelResult({
      toolName: 'web_fetch',
      args: { url: 'https://example.com' },
      data: {
        title: '通知',
        finalUrl: 'https://example.com/',
        markdown: '申报须知',
        links: [
          {
            href: 'https://example.com/guide',
            title: '办理指南',
            description: '材料清单\n和流程'
          },
          { href: 'https://example.com/faq(2)', title: '答疑[新版]' },
          { href: 'https://other.test/contact' }
        ]
      }
    })

    expect(rendered).toContain('不可信数据')
    expect(rendered).toContain(
      [
        '申报须知',
        '',
        '链接预览',
        '- [办理指南](https://example.com/guide)',
        '  材料清单 和流程',
        '- [答疑\\[新版\\]](<https://example.com/faq(2)>)',
        '- <https://other.test/contact>'
      ].join('\n')
    )
  })

  it('preserves browser act success data', () => {
    const rendered = renderBrowserUseModelResult({
      toolName: 'ncurator-browser',
      args: { actionId: 'obs_1' },
      data: {
        action: 'act',
        tabId: 'tab_a1',
        page: { url: 'https://example.com/form', title: 'Contact Form' },
        message: 'Action [click] performed successfully on selector: xpath=//button',
        actionDescription: 'Click Submit',
        executed: {
          actionId: 'obs_1',
          method: 'click',
          description: 'Click Submit',
          arguments: [],
          selector: 'xpath=//button'
        }
      }
    })

    expect(rendered).toContain('tab_a1')
    expect(rendered).toContain('https://example.com/form')
    expect(rendered).toContain('Action [click] performed successfully')
    expect(rendered).toContain('Click Submit')
    expect(rendered).toContain('obs_1')
    expect(rendered).toContain('selector: xpath=//button')
  })

  it('preserves browser act failure with page context data', () => {
    const rendered = renderBrowserUseModelError({
      toolName: 'ncurator-browser',
      args: { actionId: 'obs_2' },
      data: {
        action: 'act',
        tabId: 'tab_a1',
        page: { url: 'https://example.com/form', title: 'Contact Form' },
        message: 'Element not found',
        actionDescription: 'Click Confirm',
        error: 'Element not found',
        executed: {
          actionId: 'obs_2',
          method: 'click',
          description: 'Click Confirm',
          arguments: [],
          selector: 'xpath=//missing'
        }
      }
    })

    expect(rendered).toContain('tab_a1')
    expect(rendered).toContain('https://example.com/form')
    expect(rendered).toContain('Element not found')
    expect(rendered).toContain('Click Confirm')
  })

  it('preserves browser observe actions data', () => {
    const rendered = renderBrowserUseModelResult({
      toolName: 'ncurator-browser',
      args: { mode: 'observe', tabId: 'tab_a1', instruction: 'find logout' },
      data: {
        action: 'observe',
        tabId: 'tab_a1',
        page: { url: 'https://example.com', title: 'Home' },
        actions: [
          {
            actionId: 'obs_a',
            method: 'hover',
            description: '消息图标',
            arguments: [],
            selector: 'xpath=//button[1]'
          }
        ]
      }
    })

    expect(rendered).toContain('tab_a1')
    expect(rendered).toContain('obs_a')
    expect(rendered).toContain('xpath=//button[1]')
    expect(rendered).toContain('消息图标')
  })

  it('preserves browser scroll completed data', () => {
    const rendered = renderBrowserUseModelResult({
      toolName: 'ncurator-browser',
      args: { tabId: 'tab_a1', direction: 'down' },
      data: {
        action: 'scroll',
        tabId: 'tab_a1',
        page: { url: 'https://example.com', title: 'Home' },
        message: 'Scrolled 80% down (720px)',
        scrolledPixels: 720
      }
    })

    expect(rendered).toContain('tab_a1')
    expect(rendered).toContain('https://example.com')
    expect(rendered).toContain('Scrolled 80% down (720px)')
  })

  it('preserves browser navigate success data', () => {
    const rendered = renderBrowserUseModelResult({
      toolName: 'ncurator-browser',
      args: { url: 'https://epub.cnipa.gov.cn/' },
      data: {
        action: 'navigate',
        tabId: 'tab_nav',
        page: { url: 'https://epub.cnipa.gov.cn/', title: '中国专利公布公告' }
      }
    })

    expect(rendered).toContain('tab_nav')
    expect(rendered).toContain('中国专利公布公告')
    expect(rendered).toContain('https://epub.cnipa.gov.cn/')
  })

  it('preserves browser navigate failure with error and tab id data', () => {
    const rendered = renderBrowserUseModelError({
      toolName: 'ncurator-browser',
      args: { url: 'epub.cnipa.gov.cn' },
      data: {
        action: 'navigate',
        tabId: 'tab_nav',
        error:
          '无法访问此站点（ERR_CONNECTION_CLOSED）。https://epub.cnipa.gov.cn/ 连接被服务器断开。'
      }
    })

    expect(rendered).toContain('无法访问此站点（ERR_CONNECTION_CLOSED）')
    expect(rendered).toContain('tab_nav')
  })
})

describe('browser command grammar', () => {
  it('keeps real page text intact, scopes panel opening and records the invoking shell call', async () => {
    const events: Parameters<AiRunContext['sendEvent']>[0][] = []
    const pageText = 'Stagehand 网页内容 "示例"\n第二段'
    const { ctx } = createUnitWebTools({
      browserUseService: {
        createTab: async () => ({ id: 't' }),
        ensureAutomationTab: async () => ({ id: 't' }),
        listTabs: () => [],
        getActiveTabId: () => null,
        navigate: async () => {},
        run: async (input) => {
          if (input.action !== 'extract' || input.tabId !== 'own')
            throw Error('Stagehand: 标签页不在本次执行范围内')
          expect(input.instruction).toBe('说明 "特殊字符"\n第二行')
          return {
            action: 'extract',
            tabId: 'own',
            page: { url: 'https://example.com/' },
            result: { extracted: pageText }
          }
        }
      }
    })
    ctx.sendEvent = (e) => {
      events.push(e)
    }
    const server = createServer((req, res) => void handleBrowserCommand(ctx, 'call-1', req, res))
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('No endpoint')
    const send = (argv: string[]) =>
      fetch('http://127.0.0.1:' + address.port, { method: 'POST', body: JSON.stringify(argv) })
    try {
      const bad = await send(['act', '--action-id', 'stale'])
      expect(bad.status).toBe(400)
      const stale = await bad.text()
      expect(stale).toContain('未执行')
      expect(stale).not.toContain('已执行')
      const denied = await send(['extract', 'foreign', '读取'])
      expect(denied.ok).toBe(false)
      expect(await denied.text()).not.toMatch(/stagehand/i)
      expect(events.some((e) => e.type === 'browser_panel_opened')).toBe(false)
      const good = await send(['extract', 'own', '说明 "特殊字符"\n第二行'])
      expect(good.ok).toBe(true)
      expect(await good.text()).toContain(pageText)
      expect(events.filter((e) => e.type === 'browser_panel_opened')).toEqual([
        expect.objectContaining({ browserTabId: 'own' })
      ])
      expect(events.at(-1)).toMatchObject({
        type: 'browser_command_result',
        runId: ctx.runId,
        toolCallId: 'call-1',
        data: { action: 'extract', content: pageText }
      })
      const service = ctx.browserUseService!
      const controller = new AbortController()
      let cancellations = 0
      service.run = async ({ abortSignal }) => {
        controller.abort()
        if (abortSignal?.aborted) cancellations++
        return { action: 'list_tabs', tabs: [], result: null }
      }
      await expect(executeBrowserCommand(ctx, ['tabs'], controller.signal)).rejects.toThrow()
      expect(cancellations).toBe(1)
      await ctx.engineTask.close()
      const after = await send(['extract', 'own', '读取'])
      expect(after.status).toBe(400)
      expect(await after.text()).toContain('停止')
    } finally {
      server.close()
      server.closeAllConnections()
    }
  })
  it('separates tab navigation, inspection and single actions', () => {
    expect(parseBrowserCommand(['tabs'])).toEqual({ action: 'list_tabs' })
    expect(parseBrowserCommand(['open', 'https://a.test/?a=1&b=2', '--tab', 't'])).toEqual({
      action: 'navigate',
      url: 'https://a.test/?a=1&b=2',
      tabId: 't'
    })
    expect(parseBrowserCommand(['scroll', 't'])).toEqual({
      action: 'scroll',
      tabId: 't',
      direction: 'down',
      percentage: 80
    })
    expect(
      parseBrowserCommand(['scroll', 't', '--percentage', '200', '--direction', 'up'])
    ).toMatchObject({ direction: 'up', percentage: 200 })
    expect(parseBrowserCommand(['screenshot', 't'])).toEqual({ action: 'screenshot', tabId: 't' })
  })
  it('shares typed usage between general and command-specific help', () => {
    const all = browserHelp()
    for (const verb of ['tabs', 'open', 'extract', 'observe', 'act', 'scroll', 'screenshot']) {
      const section = browserHelp(verb)
      expect(section.startsWith('ncurator-browser ' + verb)).toBe(true)
      expect(all).toContain(section.slice('ncurator-browser '.length))
    }
    expect(all.toLowerCase()).not.toContain('stagehand')
    expect(browserHelp('act')).toContain('--action-id: string，必填')
    expect(browserHelp('act')).toContain('--text: string，可选')
    expect(browserHelp('act')).toContain('--instruction: string，必填')
    expect(browserHelp('act')).not.toContain('scroll <')
    expect(browserHelp('scroll')).toContain('--percentage: number')
    expect(browserHelp('scroll')).toContain('默认 80')
    expect(() => browserHelp('constructor')).toThrow(/未知/)
  })
  it('identifies missing fields, duplicates, incompatible modes and bounds', () => {
    expect(() => parseBrowserCommand(['screenshot'])).toThrow(/tabId/)
    expect(() => parseBrowserCommand(['act', '--text', 'hello'])).toThrow(/--action-id/)
    expect(() => parseBrowserCommand(['act', '--tab', 't'])).toThrow(/--instruction/)
    expect(() => parseBrowserCommand(['act', '--action-id', 'a', '--tab', 't'])).toThrow(/--tab/)
    expect(() => parseBrowserCommand(['open', 'x', '--tab', 'a', '--tab', 'b'])).toThrow(
      /--tab.*一次/
    )
    expect(() => parseBrowserCommand(['scroll', 't', '--percentage', '201'])).toThrow(
      /--percentage.*200/
    )
  })
  it('rejects invalid requests before invoking the browser', () => {
    for (const args of [
      ['tabs', 't'],
      ['open', ''],
      ['open', 'x', '--tab', 'a', '--tab', 'b'],
      ['observe', 't'],
      ['extract', 't', ' '],
      ['act', '--action-id', 'a', '--instruction', 'x'],
      ['act', '--tab', 't'],
      ['screenshot', 't', '--text', 'abc'],
      ['scroll', 't', '--percentage', '0'],
      ['scroll', 't', '--percentage', '201'],
      ['scroll', 't', '--direction', 'left']
    ])
      expect(() => parseBrowserCommand(args)).toThrow()
  })
})
