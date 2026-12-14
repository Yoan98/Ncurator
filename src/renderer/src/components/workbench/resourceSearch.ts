import type { BrowserTabListResponse, FileReference } from '../../../../shared/types'

export type HistoryItem = NonNullable<BrowserTabListResponse['history']>[number]
export type ResourceChoice =
  | { kind: 'file'; file: FileReference }
  | { kind: 'history'; url: string; title: string }
  | { kind: 'address' | 'search'; url: string }

export const webSearchUrl = (query: string): string =>
  'https://www.bing.com/search?q=' + encodeURIComponent(query.trim())

export const getWebAddress = (input: string): string | undefined => {
  const value = input.trim()
  if (!value || /[\s\\]/u.test(value)) return
  const explicit = /^https?:\/\//i.test(value)
  const local = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])([:/?#]|$)/i.test(value)
  if (!explicit && !local) {
    if (!/^[^/?#:@]+\.[^/?#:@]+(:\d+)?([/?#]|$)/u.test(value)) return
    if (/\.(md|docx?|pptx?|xlsx?|pdf|txt|csv|png|jpe?g|webp|mp[34]|mov|srt|json|zip)$/i.test(value))
      return
  }
  try {
    const url = new URL(explicit ? value : 'https://' + value)
    return url.href
  } catch {
    return
  }
}

export const resourceChoices = (
  query: string,
  files: FileReference[],
  history: HistoryItem[]
): ResourceChoice[] => {
  const value = query.trim()
  if (!value) return []
  const term = value.toLowerCase()
  const exact = (file: FileReference) =>
    [file.name, file.relativePath, file.absolutePath].some((path) => path.toLowerCase() === term)
  const choices: ResourceChoice[] = []
  for (const file of files.filter(exact)) choices.push({ kind: 'file', file })
  const url = getWebAddress(value)
  if (url && !choices.length) choices.push({ kind: 'address', url })
  choices.push({ kind: 'search', url: webSearchUrl(value) })
  for (const file of files.filter((file) => !exact(file)).slice(0, 4)) {
    choices.push({ kind: 'file', file })
  }
  const visits = history.filter(
    (entry) => entry.url !== url && (entry.title + ' ' + entry.url).toLowerCase().includes(term)
  )
  for (const entry of visits.slice(0, 3)) choices.push({ kind: 'history', ...entry })
  return choices
}
