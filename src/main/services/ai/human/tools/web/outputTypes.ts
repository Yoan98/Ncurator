type WebSearchResultItem = {
  rank: number
  title: string
  url: string
  snippet?: string
}

export type WebSearchSearchOutput = {
  query: string
  results: WebSearchResultItem[]
}

export type WebSearchFetchFailureOutput = {
  error: string
  requestedUrl: string
  finalUrl?: string
  statusCode?: number
}
