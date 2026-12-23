import type { JsonObject, JsonValue } from '../../../../../shared/types'
import type { ToolCallResult, ToolResourceContext } from '../types'
import { readToolErrorMessage, resolveToolErrorMessage } from './toolError'

const isJsonObject = (value: JsonValue | undefined): value is JsonObject =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

const normalizeText = (value: string): string => value.trim().replace(/\s+/g, ' ')

const readStringField = (obj: JsonObject, key: string): string | undefined => {
  const value = obj[key]
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

const readNumberField = (obj: JsonObject, key: string): number | undefined => {
  const value = obj[key]
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

const readNumberTextField = (obj: JsonObject, key: string): string | undefined => {
  const value = readNumberField(obj, key)
  return typeof value === 'number' ? String(value) : undefined
}

const renderPrimitive = (value: JsonValue | undefined): string | undefined => {
  if (typeof value === 'string') {
    const text = normalizeText(value)
    return text || undefined
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value === null) return 'null'
  return undefined
}

const renderKeyValuePairs = (pairs: Array<[string, string | undefined]>): string => {
  const parts = pairs
    .map(([label, value]) => {
      const text = String(value || '').trim()
      return text ? `${label}=${text}` : ''
    })
    .filter(Boolean)
  return parts.join('；')
}

const renderGenericArrayItem = (value: JsonValue, index: number): string => {
  const primitive = renderPrimitive(value)
  if (primitive) return `${index + 1}. ${primitive}`

  if (isJsonObject(value)) {
    const name =
      readStringField(value, 'nodeId') ||
      readStringField(value, 'document_name') ||
      readStringField(value, 'name') ||
      readStringField(value, 'id') ||
      readStringField(value, 'docId')
    const text =
      readStringField(value, 'text') ||
      readStringField(value, 'preview') ||
      readStringField(value, 'summary') ||
      readStringField(value, 'message') ||
      readStringField(value, 'error') ||
      readStringField(value, 'output') ||
      readStringField(value, 'stdout') ||
      readStringField(value, 'stderr') ||
      readStringField(value, 'beforeText') ||
      readStringField(value, 'afterText')

    const inline = renderKeyValuePairs([
      ['name', name],
      ['text', text]
    ])
    if (inline) return `${index + 1}. ${inline}`
  }

  return `${index + 1}. ${JSON.stringify(value)}`
}

const renderGenericArray = (items: JsonValue[]): string =>
  items.length > 0 ? items.map(renderGenericArrayItem).join('\n') : '返回 0 项'

const renderObjectFieldValue = (value: JsonValue): string | undefined => {
  const primitive = renderPrimitive(value)
  if (primitive) return primitive
  if (Array.isArray(value)) return renderGenericArray(value)
  if (isJsonObject(value)) return renderGenericObject(value)
  return undefined
}

const renderGenericObject = (obj: JsonObject): string => {
  return Object.entries(obj)
    .map(([key, value]) => {
      const rendered = renderObjectFieldValue(value)
      if (!rendered) return ''
      return rendered.includes('\n') ? `${key}:\n${rendered}` : `${key}=${rendered}`
    })
    .filter(Boolean)
    .join('\n')
}

const renderWebSearchLinkList = (value: JsonValue | undefined): string => {
  if (!Array.isArray(value) || value.length === 0) return 'none'

  return value
    .map((item, index) => {
      if (!isJsonObject(item)) return renderGenericArrayItem(item, index)
      return `${index + 1}. ${renderKeyValuePairs([
        ['href', readStringField(item, 'href')],
        ['text', readStringField(item, 'text')],
        ['title', readStringField(item, 'title')],
        ['intrinsicScore', readNumberTextField(item, 'intrinsicScore')],
        ['contextualScore', readNumberTextField(item, 'contextualScore')],
        ['totalScore', readNumberTextField(item, 'totalScore')]
      ])}`
    })
    .join('\n')
}

const renderWebSearchLinks = (value: JsonValue | undefined): string => {
  if (!isJsonObject(value)) return 'none'

  return [
    'internal:',
    renderWebSearchLinkList(value.internal),
    'external:',
    renderWebSearchLinkList(value.external)
  ].join('\n')
}

const renderWebSearchFetchResult = (obj: JsonObject): string =>
  [
    renderKeyValuePairs([
      ['requestedUrl', readStringField(obj, 'requestedUrl')],
      ['finalUrl', readStringField(obj, 'finalUrl')],
      ['title', readStringField(obj, 'title')],
      ['publishedAt', readStringField(obj, 'publishedAt')]
    ]),
    'selected page content:',
    'markdown:',
    readStringField(obj, 'markdown') || 'none',
    'links:',
    renderWebSearchLinks(obj.links)
  ]
    .filter(Boolean)
    .join('\n')

const renderWebSearchSearchResult = (obj: JsonObject): string =>
  [
    renderKeyValuePairs([['query', readStringField(obj, 'query')]]),
    'results:',
    ...(Array.isArray(obj.results)
      ? obj.results.map((item, index) => {
          if (!isJsonObject(item)) return `${index + 1}. ${renderGenericArrayItem(item, index)}`
          return `${index + 1}. ${renderKeyValuePairs([
            ['rank', readNumberTextField(item, 'rank')],
            ['title', readStringField(item, 'title')],
            ['url', readStringField(item, 'url')],
            ['snippet', readStringField(item, 'snippet')]
          ])}`
        })
      : ['none'])
  ].join('\n')

const renderWebSearchResult = (obj: JsonObject): string => {
  if (Array.isArray(obj.results)) return renderWebSearchSearchResult(obj)
  if (typeof obj.markdown === 'string' || readStringField(obj, 'requestedUrl')) {
    return renderWebSearchFetchResult(obj)
  }
  return renderGenericObject(obj)
}

export const renderToolResourceContextText = (
  resourceContext: ToolResourceContext | undefined
): string | undefined => {
  if (!resourceContext) return undefined

  return renderKeyValuePairs([
    ['family', resourceContext.family],
    ['effectKind', resourceContext.effectKind],
    ['sourcePath', resourceContext.sourcePath],
    ['previousRevisionRef', resourceContext.previousRevisionRef],
    ['currentRevisionRef', resourceContext.currentRevisionRef]
  ])
}

export const renderToolResultDataText = (
  result: Pick<ToolCallResult, 'toolName' | 'data'>
): string | undefined => {
  const value = result.data
  const primitive = renderPrimitive(value)
  if (primitive) return primitive

  if (Array.isArray(value)) return renderGenericArray(value)
  if (!isJsonObject(value)) return undefined

  switch (result.toolName) {
    case 'web_fetch':
    case 'web_search':
      return renderWebSearchResult(value)
    default:
      return renderGenericObject(value)
  }
}

export const buildToolCallDisplayText = (result: Pick<ToolCallResult, 'toolName' | 'ok'>): string =>
  `调用工具 ${result.toolName}（${result.ok ? '成功' : '失败'}）`

export const resolveToolResultErrorText = (
  result: Pick<ToolCallResult, 'toolName' | 'data'>
): string => {
  const data = result.data
  const error = readToolErrorMessage(data)
  if (error) return error
  const output = isJsonObject(data)
    ? readToolErrorMessage(data.output) ||
      readToolErrorMessage(data.stdout) ||
      readToolErrorMessage(data.stderr)
    : undefined
  return resolveToolErrorMessage(result.toolName, output)
}
