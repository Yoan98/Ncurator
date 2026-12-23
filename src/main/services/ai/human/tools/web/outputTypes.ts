export type WebSearchLinkItem = {
  href: string
  text?: string
  title?: string
}

export type WebSearchResultItem = {
  rank: number
  title: string
  url: string
  snippet?: string
}

export type WebSearchSearchOutput = {
  query: string
  results: WebSearchResultItem[]
}

export type WebSearchFetchOutput = {
  requestedUrl: string
  finalUrl: string
  title?: string
  markdown: string
  links: {
    internal: WebSearchLinkItem[]
    external: WebSearchLinkItem[]
  }
  publishedAt?: string
}

export type WebSearchFetchFailureOutput = {
  error: string
  requestedUrl: string
  finalUrl?: string
  statusCode?: number
}
