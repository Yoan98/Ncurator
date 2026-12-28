import { buildDesktopAppGatewayHeaders } from '../officialApi/appClient'

const requests = new Map<string, Promise<unknown>>()

// Domestic free and preset models use the same public response. Never cache a completed request here.
export function fetchPublicCatalog(url: string): Promise<unknown> {
  const pending = requests.get(url)
  if (pending) return pending
  const request = load(url).finally(() => requests.delete(url))
  requests.set(url, request)
  return request
}

async function load(url: string): Promise<unknown> {
  const response = await fetch(url, {
    method: 'GET',
    redirect: 'error',
    headers: {
      Accept: 'application/json',
      ...buildDesktopAppGatewayHeaders({ method: 'GET', url, body: '' })
    },
    signal: AbortSignal.timeout(15_000)
  })
  if (!response.ok) {
    const body = await response.text()
    throw new Error(
      [`HTTP ${response.status} ${response.statusText}`.trim(), body].filter(Boolean).join('\n\n')
    )
  }
  return response.json()
}
