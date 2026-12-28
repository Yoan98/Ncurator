import { bindTool } from '../utils/bindTool'
import { createToolEventEmitter } from '../utils/toolEvents'
import type { ToolFamilyDefinition } from '../types'
import type { WebSearchResult } from '../../../../webCrawler/types'
import { WebSourceService } from '../../../../web/WebSourceService'
import type { WebSearchFetchFailureOutput, WebSearchSearchOutput } from './outputTypes'
import { isCancelledError } from '../../../utils/runFailure'

const webSourceService = new WebSourceService()

const buildFetchFailureOutput = (
  error: Error & { requestedUrl?: string; finalUrl?: string; statusCode?: number },
  url: string
): WebSearchFetchFailureOutput => ({
  error: error.message || String(error),
  requestedUrl: error.requestedUrl || url,
  ...(error.finalUrl ? { finalUrl: error.finalUrl } : {}),
  ...(error.statusCode !== undefined ? { statusCode: error.statusCode } : {})
})

const buildSearchOutput = (searchResult: WebSearchResult): WebSearchSearchOutput => ({
  query: searchResult.query,
  results: searchResult.results.map((item) => ({
    rank: item.rank,
    title: item.title,
    url: item.url,
    ...(item.snippet ? { snippet: item.snippet } : {})
  }))
})

export const webToolFamily: ToolFamilyDefinition = {
  familyId: 'web',
  buildTools: ({ ctx, runId, taskId }) => {
    const emitter = createToolEventEmitter({ ctx, runId, taskId })
    const crawler = () => {
      ctx.checkCancelled()
      if (!ctx.webCrawlerService) throw new Error('网页服务不可用')
      return ctx.webCrawlerService
    }
    return [
      bindTool('web_search', {
        emitter,
        execute: async ({ query }) =>
          buildSearchOutput(await crawler().search({ query, abortSignal: ctx.abortSignal }))
      }),
      bindTool('web_fetch', {
        emitter,
        execute: async ({ url }) => {
          const service = crawler()
          let crawlUrl = url
          try {
            crawlUrl = webSourceService.normalizeUrl(url).url
            return await service.crawl({ url: crawlUrl, abortSignal: ctx.abortSignal })
          } catch (error) {
            if (isCancelledError(error)) throw error
            return buildFetchFailureOutput(
              error instanceof Error ? error : new Error(String(error)),
              crawlUrl
            )
          }
        }
      })
    ]
  }
}
