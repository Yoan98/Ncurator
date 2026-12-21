import { createHmac, createHash } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  APP_CLIENT_HEADER,
  APP_NONCE_HEADER,
  APP_SIGNATURE_HEADER,
  APP_TIMESTAMP_HEADER,
  buildAppGatewaySignaturePayload,
  buildDesktopAppGatewayHeaders,
  createFreeModelFetch
} from '../../../../src/main/services/officialApi/appClient'
import { readJwtExpiryMs } from '../../../../src/main/services/officialApi/freeModelToken'

const originalSecret = process.env.NCURATOR_APP_SECRET_DESKTOP

vi.mock('../../../../src/main/services/app/ServiceEnvironment', () =>
  import('../../../harness/core/desktopGatewayEnvironment'))

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  if (originalSecret === undefined) delete process.env.NCURATOR_APP_SECRET_DESKTOP
  else process.env.NCURATOR_APP_SECRET_DESKTOP = originalSecret
})

const jwt = (name: string): string =>
  `${name}.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 5400 })).toString('base64url')}.signature`

describe('all free models use the official proxy', () => {
  it.each(['glm-4.7-flash', 'glm-4-flash-250414', 'grok-4.5', 'Qwen/Qwen3.8-Flash-Next'])(
    'signs %s requests with a temporary credential',
    async (model) => {
      vi.resetModules()
      process.env.NCURATOR_APP_SECRET_DESKTOP = 'unit-test-secret'
      const { seedFreeModelToken } =
        await import('../../../../src/main/services/officialApi/freeModelToken')
      const credential = jwt('seed')
      seedFreeModelToken(credential, 'https://www.guanzhangai.cn')
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ choices: [] }))
      vi.stubGlobal('fetch', fetchMock)
      const body = JSON.stringify({
        model,
        messages: [{ role: 'user', content: '你好' }],
        stream: true
      })
      const response = await createFreeModelFetch()(
        'https://www.guanzhangai.cn/api/v1/free/chat/completions',
        { method: 'POST', body }
      )
      expect(response.status).toBe(200)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      const init = fetchMock.mock.calls[0][1]
      const headers = new Headers(init?.headers)
      expect(headers.get('Authorization')).toBe(`Bearer ${credential}`)
      expect(headers.get(APP_SIGNATURE_HEADER)).toMatch(/^[0-9a-f]{64}$/)
      expect(init?.body).toBe(body)
    }
  )

  it('refreshes on proxy 401 once and signs the retry with a fresh nonce', async () => {
    vi.resetModules()
    process.env.NCURATOR_APP_SECRET_DESKTOP = 'unit-test-secret'
    const { seedFreeModelToken } =
      await import('../../../../src/main/services/officialApi/freeModelToken')
    seedFreeModelToken(jwt('seed'), 'https://www.guanzhangai.cn')
    const refreshed = jwt('refreshed')
    const requests: Array<{ url: string; headers: Headers; body: BodyInit | null | undefined }> = []
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
      requests.push({ url: String(input), headers: new Headers(init?.headers), body: init?.body })
      if (String(input).endsWith('/free/token')) return Response.json({ token: refreshed })
      return requests.length === 1
        ? new Response('', { status: 401 })
        : Response.json({ choices: [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const body = JSON.stringify({ model: 'grok-4.5', messages: [], stream: true })
    expect(
      (
        await createFreeModelFetch()('https://www.guanzhangai.cn/api/v1/free/chat/completions', {
          method: 'POST',
          body
        })
      ).status
    ).toBe(200)
    expect(requests).toHaveLength(3)
    expect(requests[1].url).toBe('https://www.guanzhangai.cn/api/v1/free/token')
    expect(requests[2].headers.get('Authorization')).toBe(`Bearer ${refreshed}`)
    expect(requests[2].headers.get(APP_NONCE_HEADER)).not.toBe(
      requests[0].headers.get(APP_NONCE_HEADER)
    )
    expect(requests[2].body).toBe(body)
  })

  it('does not renew JWTs for provider failures or send credentials to other hosts', async () => {
    vi.resetModules()
    vi.stubEnv('NCURATOR_APP_SECRET_DESKTOP', 'unit-test-secret')
    const { seedFreeModelToken } =
      await import('../../../../src/main/services/officialApi/freeModelToken')
    seedFreeModelToken(jwt('seed'), 'https://www.guanzhangai.cn')
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response('upstream failed', { status: 502 }))
    vi.stubGlobal('fetch', fetchMock)
    const send = createFreeModelFetch()
    expect((await send('https://www.guanzhangai.cn/api/v1/free/chat/completions')).status).toBe(502)
    await expect(send('https://example.com/api/v1/free/chat/completions')).rejects.toThrow(
      '免费模型调用地址无效'
    )
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('desktop app gateway headers', () => {
  it('blocks official request signing when the application key is missing', () => {
    delete process.env.NCURATOR_APP_SECRET_DESKTOP
    expect(() =>
      buildDesktopAppGatewayHeaders({
        method: 'GET',
        url: 'https://www.guanzhangai.cn/api/v1/free-models'
      })
    ).toThrow('Missing official application key')
  })

  it('signs method, path, timestamp, nonce and body hash', () => {
    process.env.NCURATOR_APP_SECRET_DESKTOP = 'unit-test-secret'
    const headers = buildDesktopAppGatewayHeaders({
      method: 'POST',
      url: 'https://www.guanzhangai.cn/api/v1/free/token',
      body: ''
    })
    expect(headers[APP_CLIENT_HEADER]).toBe('desktop')
    expect(headers[APP_TIMESTAMP_HEADER]).toMatch(/^\d+$/)
    expect(headers[APP_NONCE_HEADER]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    )
    const payload = buildAppGatewaySignaturePayload({
      method: 'POST',
      path: '/api/v1/free/token',
      timestamp: headers[APP_TIMESTAMP_HEADER],
      nonce: headers[APP_NONCE_HEADER],
      body: ''
    })
    const expected = createHmac('sha256', 'unit-test-secret').update(payload, 'utf8').digest('hex')
    expect(headers[APP_SIGNATURE_HEADER]).toBe(expected)
    expect(payload.split('\n')[4]).toBe(createHash('sha256').update('', 'utf8').digest('hex'))
  })
})

describe('free model token expiry', () => {
  it('reads exp from an unsigned JWT payload', () => {
    const payload = Buffer.from(JSON.stringify({ exp: 1_800_000_000 }), 'utf8')
      .toString('base64')
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/g, '')
    expect(readJwtExpiryMs(`aaa.${payload}.bbb`)).toBe(1_800_000_000 * 1000)
  })
})

describe('fixed official service regions', () => {
  it('keeps credentials and a running request bound to the selected origin', async () => {
    vi.resetModules()
    process.env.NCURATOR_APP_SECRET_DESKTOP = 'unit-test-secret'
    const { seedFreeModelToken } =
      await import('../../../../src/main/services/officialApi/freeModelToken')
    const domestic = jwt('domestic')
    seedFreeModelToken(domestic, 'https://www.guanzhangai.cn')
    seedFreeModelToken(jwt('international'), 'https://www.ncurator.com')
    const requests: Array<{ url: string; authorization: string | null }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn<typeof fetch>().mockImplementation(async (input, init) => {
        requests.push({
          url: String(input),
          authorization: new Headers(init?.headers).get('authorization')
        })
        return Response.json({ choices: [] })
      })
    )
    expect(() => createFreeModelFetch('https://www.ncurator.com/api/v1/free')).toThrow(
      'Invalid official model origin'
    )
    await createFreeModelFetch('https://www.guanzhangai.cn/api/v1/free')(
      'https://www.guanzhangai.cn/api/v1/free/chat/completions',
      { method: 'POST', body: '{}' }
    )
    expect(requests.map((request) => request.authorization)).toEqual([`Bearer ${domestic}`])
    expect(requests[0].url).toContain('www.guanzhangai.cn')
  })

  it('surfaces international network failures without retrying another region', async () => {
    vi.stubEnv('NCURATOR_DISTRIBUTION', 'international')
    vi.stubEnv('NCURATOR_APP_SECRET_DESKTOP', 'unit-international-key')
    vi.resetModules()
    const { createFreeModelFetch } =
      await import('../../../../src/main/services/officialApi/appClient')
    const { seedFreeModelToken } =
      await import('../../../../src/main/services/officialApi/freeModelToken')
    seedFreeModelToken(jwt('international'), 'https://www.ncurator.com')
    const network = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('network unavailable'))
    vi.stubGlobal('fetch', network)
    const send = createFreeModelFetch('https://www.ncurator.com/api/v1/free')
    await expect(send('https://www.ncurator.com/api/v1/free/chat/completions')).rejects.toThrow(
      'network unavailable'
    )
    expect(network).toHaveBeenCalledTimes(1)
    expect(String(network.mock.calls[0][0])).toContain('www.ncurator.com')
    await expect(send('https://www.guanzhangai.cn/api/v1/free/chat/completions')).rejects.toThrow(
      '免费模型调用地址无效'
    )
    expect(network).toHaveBeenCalledTimes(1)
  })
})

it('signs the canonical v2 body and renews only the API-origin ticket', async () => {
  vi.resetModules()
  const secret = 'test-domestic-gateway-v2-key'
  vi.stubEnv('NCURATOR_APP_SECRET_DESKTOP', secret)
  const { seedFreeModelToken } =
    await import('../../../../src/main/services/officialApi/freeModelToken')
  seedFreeModelToken(jwt('legacy-seed'), 'https://www.guanzhangai.cn')
  const seedToken = jwt('v2-seed')
  const refreshToken = jwt('v2-refresh')
  seedFreeModelToken(seedToken)
  const route = '/api/v2/free/chat/completions'
  const url = 'https://api.guanzhangai.cn' + route
  const calls: RequestInit[] = []
  const fetchMock = vi.fn<typeof fetch>().mockImplementation(async (target, init) => {
    if (String(target).endsWith('/free/token')) {
      expect(target).toBe('https://api.guanzhangai.cn/api/v1/free/token')
      return Response.json({ token: refreshToken })
    }
    calls.push({ ...init, headers: new Headers(init?.headers) })
    return new Response('', { status: calls.length === 1 ? 401 : 200 })
  })
  vi.stubGlobal('fetch', fetchMock)
  const send = createFreeModelFetch('https://api.guanzhangai.cn/api/v2/free')
  const body = '{ "model": "9007199254740993", "messages": [], "stream": true }'
  expect((await send(url, { method: 'POST', body })).status).toBe(200)
  expect(calls).toHaveLength(2)
  for (const call of calls) {
    expect(call.body).toBe(JSON.stringify(JSON.parse(body)))
    const headers = new Headers(call.headers)
    const payload = buildAppGatewaySignaturePayload({
      method: 'POST',
      path: route,
      timestamp: headers.get(APP_TIMESTAMP_HEADER)!,
      nonce: headers.get(APP_NONCE_HEADER)!,
      body: String(call.body)
    })
    expect(headers.get(APP_SIGNATURE_HEADER)).toBe(
      createHmac('sha256', secret).update(payload).digest('hex')
    )
  }
  expect(new Headers(calls[0].headers).get(APP_NONCE_HEADER)).not.toBe(
    new Headers(calls[1].headers).get(APP_NONCE_HEADER)
  )
  expect(new Headers(calls[0].headers).get('authorization')).toBe(`Bearer ${seedToken}`)
  expect(new Headers(calls[1].headers).get('authorization')).toBe(`Bearer ${refreshToken}`)
  await expect(send(url, { method: 'POST', body: '{"model":"old-model"}' })).rejects.toThrow(
    '免费模型编号无效'
  )
  await expect(send('https://www.guanzhangai.cn' + route, { method: 'POST', body })).rejects.toThrow(
    '免费模型调用地址无效'
  )
  await expect(send('https://www.ncurator.com' + route, { method: 'POST', body })).rejects.toThrow(
    '免费模型调用地址无效'
  )
  expect(fetchMock).toHaveBeenCalledTimes(3)
})
