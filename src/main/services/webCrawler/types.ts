import type { JsonObject, JsonValue } from '../../../shared/types'

export type WebCrawlerLink = {
  href: string
  title?: string
  description?: string
}

export type WebCrawlerResult = {
  requestedUrl: string
  finalUrl: string
  title?: string
  markdown: string
  links: WebCrawlerLink[]
  publishedAt?: string
}

export type WebSearchResultItem = {
  rank: number
  title: string
  url: string
  snippet?: string
}

export type WebSearchResult = {
  query: string
  results: WebSearchResultItem[]
  raw: JsonObject
}

export type WebCrawlerService = {
  crawl: (input: { url: string; abortSignal?: AbortSignal }) => Promise<WebCrawlerResult>
  search: (input: { query: string; abortSignal?: AbortSignal }) => Promise<WebSearchResult>
  close: () => Promise<void>
}

export type WebCrawlerSidecarRequest =
  | {
      id: string
      action: 'crawl'
      input: {
        url: string
      }
    }
  | {
      id: string
      action: 'search'
      input: {
        query: string
      }
    }

type WebCrawlerSidecarSuccessResponse = {
  id: string
  ok: true
  data: JsonObject
}

type WebCrawlerSidecarErrorResponse = {
  id: string
  ok: false
  error: string
  data?: JsonValue
}

export type WebCrawlerSidecarResponse =
  | WebCrawlerSidecarSuccessResponse
  | WebCrawlerSidecarErrorResponse
