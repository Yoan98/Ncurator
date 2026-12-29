import path from 'node:path'
import type { HumanRuntimeCache } from '../types'
import type { MarkdownLinkAccessEntry, SearchResult } from '../../../../../shared/types'
import { classifyMarkdownHref, extractMarkdownLinkHrefs } from '../../../../../shared/markdownLink'
import { resolveReferencePathsAccess, type ReferenceAccessRequest } from './evidenceReferenceAccess'

// A file link cannot distinguish two pages. Keep ambiguity for the entire run.
export const rememberPdfHits = (cache: HumanRuntimeCache, rows: SearchResult[]): void => {
  for (const row of rows) {
    if (!row.file_path || !/\.pdf$/i.test(row.file_path)) continue
    const file = path.normalize(row.file_path)
    const page = typeof row.metadata === 'object' ? row.metadata?.page : undefined
    const pages = (cache.pdfHitPages ??= new Map())
    const previous = pages.get(file)
    const unique = previous === undefined || previous === page
    pages.set(file, unique && page && Number.isSafeInteger(page) && page > 0 ? page : null)
  }
}

/**
 * Scan delivery markdown for standard file links, dedupe, resolve access once.
 * Web links are not probed — renderer treats http(s) as always openable.
 * Does not modify markdown text — returns a sidecar for renderer matching.
 */
export const resolveDeliveryLinkAccess = async (
  markdown: string,
  pdfHitPages?: HumanRuntimeCache['pdfHitPages']
): Promise<MarkdownLinkAccessEntry[]> => {
  const requests: ReferenceAccessRequest[] = []
  const requestKeys: string[] = []
  const hrefByRequestKey = new Map<string, string>()

  for (const href of extractMarkdownLinkHrefs(markdown)) {
    const classified = classifyMarkdownHref(href)
    if (classified.type !== 'file') continue

    const request: ReferenceAccessRequest = {
      resourceType: 'file',
      path: classified.path
    }
    const key = `${request.resourceType}\u0000${request.path}`
    if (hrefByRequestKey.has(key)) continue
    hrefByRequestKey.set(key, href)
    requestKeys.push(key)
    requests.push(request)
  }

  if (requests.length === 0) return []

  const resolutions = await resolveReferencePathsAccess({ references: requests })
  return resolutions.map((resolution, index) => {
    const requestKey = requestKeys[index]
    const href = (requestKey && hrefByRequestKey.get(requestKey)) || resolution.path
    const pageNumber = pdfHitPages?.get(resolution.path)
    return {
      href,
      ...(pageNumber && resolution.accessStatus === 'accessible' ? { pageNumber } : {}),
      resourceType: resolution.resourceType,
      accessStatus: resolution.accessStatus
    }
  })
}
