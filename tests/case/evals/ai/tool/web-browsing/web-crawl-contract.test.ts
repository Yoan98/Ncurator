import { executeBrowserCommand } from '../../../../../../src/main/services/browser/engine/host'
import http from 'node:http'
import { describe, it } from 'vitest'
import { createWebToolHarness } from '../../../../../harness/backend/aiToolHarness'
import { createWebCrawlerService } from '../../../../../harness/backend/webCrawlerTestUtils'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

type WebSearchFetchPayload = {
  requestedUrl?: string
  finalUrl?: string
  title?: string
  markdown?: string
  publishedAt?: string
  links?: Array<{ href: string; title?: string; description?: string }>
  error?: string
  statusCode?: number
}

const createLocalServer = async (): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> => {
  const server = http.createServer((request, response) => {
    response.setHeader('Content-Type', 'text/html; charset=utf-8')
    const currentPath = request.url || '/'
    if (currentPath === '/redirect') {
      response.writeHead(302, { Location: '/missing' })
      response.end()
      return
    }
    if (currentPath === '/missing') {
      response.statusCode = 404
      response.end('<html><title>missing</title><body>not found</body></html>')
      return
    }
    if (currentPath === '/policy') {
      response.statusCode = 200
      response.end(`
        <html>
          <head>
            <meta charset="utf-8" />
            <title>灵活就业补贴申报通知</title>
            <meta property="article:published_time" content="2026-06-10" />
          </head>
          <body>
            <main>
              灵活就业人员可申请本次补贴，申报截止时间为 2026-09-30。
            </main>
            <a href="/guide">查看办理指南</a>
          </body>
        </html>
      `)
      return
    }
    if (currentPath === '/guide') {
      response.statusCode = 200
      response.end(`
        <html>
          <head>
            <title>灵活就业补贴办理指南</title>
            <meta name="description" content="办理所需材料及提交流程。" />
          </head>
          <body>
            <main>
              办理材料包括身份证、社保缴费证明和申请表。可在线提交申请。
            </main>
            <a href="/policy">返回补贴通知</a>
          </body>
        </html>
      `)
      return
    }
    if (currentPath === '/directory') {
      response.end(`
        <html>
          <head><title>服务目录</title></head>
          <body><nav><p>服务时间为早上八点至晚上九点，每周六晚上系统例行维护。请提前办理业务，维护完成后将另行发布恢复服务的通知。</p></nav></body>
        </html>
      `)
      return
    }
    if (currentPath === '/large') {
      response.statusCode = 200
      response.end(`
        <html>
          <head><title>超长通知页</title></head>
          <body>
            <article>${'补贴说明内容。'.repeat(1_200)}<p id="details"></p></article>
            <script>document.getElementById("details").textContent = "线上申报入口已开放"</script>
            <a href="/policy">返回通知</a>
          </body>
        </html>
      `)
      return
    }
    response.statusCode = 200
    response.end(`
      <html>
        <head><title>就业服务首页</title></head>
        <body>
          <main>这里汇总了通知公告和办事指南。</main>
          <a href="/policy">灵活就业补贴申报通知</a>
          <a href="/guide">灵活就业补贴办理指南</a>
          <a href="/missing">旧版入口</a>
        </body>
      </html>
    `)
  })

  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('local server address unavailable')
  return {
    baseUrl: `http://127.0.0.1:${String(address.port)}`,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error) {
            reject(error)
            return
          }
          resolve()
        })
      })
    }
  }
}

describe('ai tool web backend', () => {
  it('web-search-fetch-page-by-url', async () => {
    await runBackendCase({
      caseId: 'web-search-fetch-page-by-url',
      evaluation: 'EV-AI-TOOL-008',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['web-browsing'],
      description: '验证 web_fetch 会返回该页面的标题、markdown、发布时间与后续链接。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const server = await createLocalServer()
        const webCrawlerService = await createWebCrawlerService()
        try {
          const harness = createWebToolHarness(runtime, {
            webCrawlerService
          })
          return await harness.invoke<WebSearchFetchPayload>('web_fetch', {
            url: `${server.baseUrl}/policy`
          })
        } finally {
          await webCrawlerService.close()
          await server.close()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.requestedUrl?.endsWith('/policy') === true &&
            result.finalUrl?.endsWith('/policy') === true &&
            result.title === '灵活就业补贴申报通知' &&
            result.publishedAt === '2026-06-10' &&
            Boolean(result.markdown?.includes('申报截止时间为 2026-09-30')) &&
            !result.markdown?.includes('社保缴费证明') &&
            result.links?.some(
              (link) =>
                link.href.endsWith('/guide') &&
                link.title === '灵活就业补贴办理指南' &&
                link.description === '办理所需材料及提交流程。'
            ) === true,
          {
            name: 'web-search-fetch-returns-stable-page-fields',
            message:
              'web_fetch 应返回单页正文、时间和下一页的标题与简介，预览不应混入目标页正文。',
            data: result
          }
        )
      }
    })
  })

  it('web-search-fetch-entry-page', async () => {
    await runBackendCase({
      caseId: 'web-search-fetch-entry-page',
      evaluation: 'EV-AI-TOOL-008',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['web-browsing'],
      description: '验证 web_fetch 区分当前页正文与其他页面的链接预览。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const server = await createLocalServer()
        const webCrawlerService = await createWebCrawlerService()
        try {
          const harness = createWebToolHarness(runtime, {
            webCrawlerService
          })
          return await harness.invoke<WebSearchFetchPayload>('web_fetch', {
            url: `${server.baseUrl}/`
          })
        } finally {
          await webCrawlerService.close()
          await server.close()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.requestedUrl?.endsWith('/') === true &&
            result.title === '就业服务首页' &&
            Boolean(result.markdown?.includes('这里汇总了通知公告和办事指南')) &&
            !result.markdown?.includes('2026-09-30') &&
            result.links?.some((link) => link.href.endsWith('/policy')) === true &&
            result.links.some((link) => link.href.endsWith('/missing') && link.title === '旧版入口'),
          {
            name: 'web-search-fetch-reads-entry-page-without-auto-follow',
            message: 'web_fetch 应保留页面链接，正文只包含入口页内容。',
            data: result
          }
        )
      }
    })
  })

  it('web-search-fetch-reuses-one-sidecar-for-multiple-pages', async () => {
    await runBackendCase({
      caseId: 'web-search-fetch-reuses-one-sidecar-for-multiple-pages',
      evaluation: 'EV-AI-TOOL-008',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['web-browsing'],
      description: '验证同一个 sidecar 和 Crawl4AI 实例可以连续抓取多个页面。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const server = await createLocalServer()
        const webCrawlerService = await createWebCrawlerService()
        try {
          const harness = createWebToolHarness(runtime, { webCrawlerService })
          const policy = await harness.invoke<WebSearchFetchPayload>('web_fetch', {
            url: `${server.baseUrl}/policy`
          })
          const guide = await harness.invoke<WebSearchFetchPayload>('web_fetch', {
            url: `${server.baseUrl}/guide`
          })
          const directory = await harness.invoke<WebSearchFetchPayload>('web_fetch', {
            url: `${server.baseUrl}/directory`
          })
          return { policy, guide, directory }
        } finally {
          await webCrawlerService.close()
          await server.close()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          !result.policy.error &&
            !result.guide.error &&
            result.policy.finalUrl?.endsWith('/policy') === true &&
            result.guide.finalUrl?.endsWith('/guide') === true &&
            result.policy.markdown?.includes('申报截止时间为 2026-09-30') === true &&
            result.guide.markdown?.includes('办理材料包括身份证') === true &&
            result.directory.markdown?.includes('每周六晚上系统例行维护') === true,
          {
            name: 'web-search-fetch-reuses-sidecar-without-serialization-failure',
            message: '连续抓取应复用同一个 sidecar，过滤后正文为空的目录页也可读取原始 Markdown。',
            data: result
          }
        )
      }
    })
  })

  it('web-search-fetch-http-failure', async () => {
    await runBackendCase({
      caseId: 'web-search-fetch-http-failure',
      evaluation: 'EV-AI-TOOL-008',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['web-browsing'],
      description: '验证 web_fetch 遇到 HTTP 失败时会保留错误文本、最终 URL 和状态码。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const server = await createLocalServer()
        const webCrawlerService = await createWebCrawlerService()
        try {
          const harness = createWebToolHarness(runtime, {
            webCrawlerService
          })
          return await harness.invoke<WebSearchFetchPayload>('web_fetch', {
            url: `${server.baseUrl}/redirect`
          })
        } finally {
          await webCrawlerService.close()
          await server.close()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.error === '网页请求失败：HTTP 404' &&
            result.statusCode === 404 &&
            result.requestedUrl?.endsWith('/redirect') === true &&
            result.finalUrl?.endsWith('/missing') === true,
          {
            name: 'web-search-fetch-preserves-http-failure-fields',
            message: 'web_fetch HTTP 失败时应保留错误文本、requestedUrl/finalUrl 和状态码。',
            data: result
          }
        )
      }
    })
  })

  it('web-search-fetch-returns-full-content-without-tool-level-truncation', async () => {
    await runBackendCase({
      caseId: 'web-search-fetch-returns-full-content-without-tool-level-truncation',
      evaluation: 'EV-AI-TOOL-008',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['web-browsing'],
      description:
        '验证 web_fetch 不再在工具层对过大结果硬失败，完整正文直接返回，由 hand 层统一截断落盘。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const server = await createLocalServer()
        const webCrawlerService = await createWebCrawlerService()
        try {
          const harness = createWebToolHarness(runtime, {
            webCrawlerService
          })
          return await harness.invoke<WebSearchFetchPayload>('web_fetch', {
            url: `${server.baseUrl}/large`
          })
        } finally {
          await webCrawlerService.close()
          await server.close()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.requestedUrl?.endsWith('/large') === true &&
            result.finalUrl?.endsWith('/large') === true &&
            typeof result.markdown === 'string' &&
            result.markdown.includes('补贴说明内容。'.repeat(1_200)) &&
            result.markdown.includes('线上申报入口已开放') &&
            !result.markdown.includes('getElementById') &&
            result.links?.some((link) => link.href.endsWith('/policy')) === true &&
            !result.error,
          {
            name: 'web-search-fetch-returns-full-content',
            message: 'web_fetch 结果过大时不再硬失败，完整正文由 hand 层统一截断落盘。',
            data: result
          }
        )
      }
    })
  })

  it('browser-use-service-unavailable-error', async () => {
    await runBackendCase({
      caseId: 'browser-use-service-unavailable-error',
      evaluation: 'EV-AI-TOOL-008',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['web-browsing'],
      description: '验证 browser 在缺少内置浏览器服务时返回真实 error。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const harness = createWebToolHarness(runtime)
        return await executeBrowserCommand(harness.ctx, [
          'extract',
          'missing-tab',
          '读取当前网页正文'
        ])
      },
      assert: async (result, runtime) => {
        runtime.assertThat(result.error === '内置浏览器服务不可用', {
          name: 'browser-use-missing-service-returns-error',
          message: 'browser 缺少内置浏览器服务时应通过工具结果返回真实错误。',
          data: result
        })
      }
    })
  })
})
