import { bindTool } from '../utils/bindTool'
import { createToolEventEmitter } from '../utils/toolEvents'
import type { ToolFamilyDefinition } from '../types'
import type { WebSearchResult } from '../../../../webCrawler/types'
import { WebSourceService } from '../../../../web/WebSourceService'
import type {
  WebSearchFetchFailureOutput,
  WebSearchFetchOutput,
  WebSearchLinkItem,
  WebSearchSearchOutput
} from './outputTypes'
import { fetchHttpPage, isHttpPageFetchError } from './httpPageFetch'
import { isCancelledError } from '../../../utils/runFailure'

const WEB_SEARCH_HTTP_MARKDOWN_MIN_CHARS = 200
const webSourceService = new WebSourceService()

const getErrorMessage = (error: Error): string => error.message || String(error)

type WebCrawlerFailureDetails = Error & {
  requestedUrl?: string
  finalUrl?: string
  statusCode?: number
}

const renderLinkForAi = (link: WebSearchLinkItem): WebSearchLinkItem => ({
  href: link.href,
  ...(link.text ? { text: link.text } : {}),
  ...(link.title ? { title: link.title } : {})
})

const buildFetchOutput = (input: {
  result: {
    requestedUrl: string
    finalUrl: string
    title?: string
    markdown: string
    links: { internal: WebSearchLinkItem[]; external: WebSearchLinkItem[] }
    publishedAt?: string
  }
}): WebSearchFetchOutput => ({
  requestedUrl: input.result.requestedUrl,
  finalUrl: input.result.finalUrl,
  ...(input.result.title ? { title: input.result.title } : {}),
  markdown: input.result.markdown,
  links: {
    internal: input.result.links.internal.map(renderLinkForAi),
    external: input.result.links.external.map(renderLinkForAi)
  },
  ...(input.result.publishedAt ? { publishedAt: input.result.publishedAt } : {})
})

const buildFetchFailureOutput = (input: {
  error: Error
  fallbackUrl: string
}): WebSearchFetchFailureOutput => {
  const details = input.error as WebCrawlerFailureDetails
  const statusCode =
    typeof details.statusCode === 'number'
      ? details.statusCode
      : isHttpPageFetchError(input.error)
        ? input.error.statusCode
        : undefined
  const requestedUrl =
    details.requestedUrl ||
    (isHttpPageFetchError(input.error) ? input.error.requestedUrl : undefined) ||
    input.fallbackUrl
  const finalUrl =
    details.finalUrl || (isHttpPageFetchError(input.error) ? input.error.finalUrl : undefined)
  return {
    error: getErrorMessage(input.error),
    requestedUrl,
    ...(finalUrl ? { finalUrl } : {}),
    ...(statusCode !== undefined ? { statusCode } : {})
  }
}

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
            const crawlPage = async (): Promise<WebSearchFetchOutput> =>
              buildFetchOutput({
                result: await service.crawl({
                  url: crawlUrl,
                  topic: crawlUrl,
                  abortSignal: ctx.abortSignal
                })
              })

            const tryHttpPage = async (): Promise<WebSearchFetchOutput | null> => {
              try {
                const httpResult = await fetchHttpPage(crawlUrl)
                return httpResult.markdown.length > 0 ? httpResult : null
              } catch (error) {
                if (isHttpPageFetchError(error)) {
                  throw error
                }
                return null
              }
            }

            let payload: WebSearchFetchOutput
            const httpResult = await tryHttpPage()
            if (httpResult && httpResult.markdown.length >= WEB_SEARCH_HTTP_MARKDOWN_MIN_CHARS) {
              payload = httpResult
            } else {
              try {
                payload = await crawlPage()
              } catch (crawlError) {
                if (isCancelledError(crawlError)) throw crawlError
                if (httpResult) {
                  payload = httpResult
                } else {
                  throw crawlError
                }
              }
            }

            return payload
          } catch (error) {
            if (isCancelledError(error)) throw error
            return buildFetchFailureOutput({
              error: error instanceof Error ? error : new Error(String(error)),
              fallbackUrl: crawlUrl
            })
          }
        }
      })
    ]
  }
}
