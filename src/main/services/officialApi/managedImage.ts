import { AsyncLocalStorage } from 'node:async_hooks'
import { channel } from 'node:diagnostics_channel'
import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod/v4'
import { serviceApiUrl } from '../app/AppRuntime'
import { isProviderFailureCode, providerFailureMessage } from '../ai/providerFailure'
import { buildDesktopAppGatewayHeaders } from './appClient'
import type { DesktopAccount } from './desktopAccount'

type Scope = ReturnType<DesktopAccount['managedCallScope']>
type Generation = {
  prompt: string
  referenceImages?: string[]
  size?: string
  outputFormat: 'png' | 'jpeg'
  transparent?: boolean
}

const resultSchema = z.object({
  image: z.object({
    url: z.url({ protocol: /^https$/ }),
    width: z.number().int().positive(),
    height: z.number().int().positive(),
    format: z.enum(['png', 'jpeg'])
  }),
  ncurator: z.object({
    requestId: z.string(),
    deliveryRequired: z.boolean().optional(),
    billing: z.object({
      status: z.enum(['settled', 'settlement_pending', 'unconfirmed']),
      wallet: z.unknown().optional(),
      feeDecision: z.string().optional()
    })
  })
})

export function imageRequestId(runId: string, toolCallId: string) {
  const hash = createHash('sha256')
    .update(JSON.stringify([runId, toolCallId]))
    .digest('hex')
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-8${hash.slice(17, 20)}-${hash.slice(20, 32)}`
}

async function imageRecovery(scope: Scope, requestId: string, signal: AbortSignal) {
  for (let attempt = 0; attempt < 4; attempt++) {
    const result = await scope.recover(
      requestId,
      AbortSignal.any([signal, AbortSignal.timeout(5000)])
    )
    if (result.status === 'settled' || result.status === 'not_found') return result
    if (attempt < 3) await delay(1000, undefined, { signal })
  }
  return undefined
}

async function applyImageBilling(
  scope: Scope,
  receipt: z.infer<typeof resultSchema>['ncurator'],
  signal: AbortSignal
) {
  if (receipt.billing.status === 'settled' && receipt.billing.wallet) {
    try {
      scope.applyWallet(receipt.billing.wallet)
      return
    } catch {
      scope.assertCurrent()
    }
  }
  await imageRecovery(scope, receipt.requestId, signal).catch(() => undefined)
  signal.throwIfAborted()
  scope.assertCurrent()
}

// Electron main uses Node fetch. Correlate the upload with this call only,
// including when multiple images are submitted to the same URL concurrently.
const uploads = new AsyncLocalStorage<symbol>()
async function submitImage(
  send: typeof fetch,
  url: string,
  init: RequestInit,
  session: AbortSignal
) {
  const key = Symbol()
  const created = channel('undici:request:create')
  const sent = channel('undici:request:bodySent')
  const limit = new AbortController()
  const signal = AbortSignal.any([session, limit.signal])
  let request: object | undefined
  const expire = () => limit.abort(new DOMException('Image request timed out', 'TimeoutError'))
  let timer = setTimeout(expire, 120_000)
  function onCreate(event: unknown) {
    if (uploads.getStore() === key) request = (event as { request: object }).request
  }
  function onSent(event: unknown) {
    if (!request || (event as { request: object }).request !== request) return
    clearTimeout(timer)
    timer = setTimeout(expire, 330_000)
  }
  created.subscribe(onCreate)
  sent.subscribe(onSent)
  try {
    const response = await uploads.run(key, () => send(url, { ...init, signal }))
    const data = await response.json().catch(() => undefined)
    return { response, data, timedOut: false }
  } catch (error) {
    const timedOut =
      limit.signal.aborted || (error instanceof Error && error.name === 'TimeoutError')
    return { response: undefined, data: undefined, timedOut }
  } finally {
    created.unsubscribe(onCreate)
    sent.unsubscribe(onSent)
    clearTimeout(timer)
  }
}

export async function confirmSavedImage(scope: Scope, requestId: string) {
  const url = serviceApiUrl('domestic', '/api/v2/managed/images/generations')
  const body = JSON.stringify({ requestId, delivered: true })
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const token = await scope.accessToken()
      scope.assertCurrent()
      const signal = AbortSignal.any([scope.session, AbortSignal.timeout(5000)])
      const response = await fetch(url, {
        method: 'POST',
        body,
        signal,
        redirect: 'error',
        cache: 'no-store',
        headers: {
          ...buildDesktopAppGatewayHeaders({ method: 'POST', url, body }),
          authorization: 'Bearer ' + token,
          'content-type': 'application/json'
        }
      })
      const receipt = resultSchema.shape.ncurator.safeParse(await response.json())
      scope.assertCurrent()
      if (response.ok && receipt.success && receipt.data.requestId === requestId) {
        await applyImageBilling(scope, receipt.data, signal)
        return
      }
    } catch {
      scope.assertCurrent()
    }
  }
  // A lost acknowledgement must never cause another generation.
  await scope.recover(requestId, AbortSignal.timeout(5000)).catch(() => undefined)
}

export async function requestManagedImage(
  scope: Scope,
  requestId: string,
  generation: Generation,
  signal: AbortSignal,
  send: typeof fetch = fetch
) {
  const url = serviceApiUrl('domestic', '/api/v2/managed/images/generations')
  const body = JSON.stringify({ requestId, ...generation })
  if (Buffer.byteLength(body) > 48 * 1024 * 1024)
    throw new Error('参考图总量过大，请压缩后再使用。')
  let token = await scope.accessToken()
  let refreshed = false
  let retried = false
  for (;;) {
    signal.throwIfAborted()
    scope.assertCurrent()
    const headers = {
      ...buildDesktopAppGatewayHeaders({ method: 'POST', url, body }),
      authorization: 'Bearer ' + token,
      'content-type': 'application/json'
    }
    const { response, data, timedOut } = await submitImage(
      send,
      url,
      {
        method: 'POST',
        headers,
        body,
        redirect: 'error',
        cache: 'no-store'
      },
      scope.session
    )
    scope.assertCurrent()
    if (!response && signal.aborted) {
      // The provider may already have admitted this request even after the user stopped it.
      void scope.recover(requestId, AbortSignal.timeout(5000)).catch(() => undefined)
      signal.throwIfAborted()
    }
    if (response?.status === 401 && data?.error === 'access_token_expired' && !refreshed) {
      token = await scope.accessToken(token)
      refreshed = true
      continue
    }
    if (response && !response.ok && response.status < 500) {
      if (response.status === 401) throw new Error('请提示用户登录后才能使用')
      const code = data?.error
      if (code === 'provider_rejected') {
        const receipt = resultSchema.shape.ncurator.safeParse(data.ncurator)
        if (receipt.success && receipt.data.requestId === requestId) {
          await applyImageBilling(scope, receipt.data, signal)
        }
        throw new Error(
          typeof data.message === 'string' && data.message
            ? data.message
            : '生图服务未接受本次请求。'
        )
      }
      if (code === 'balance_insufficient') throw new Error('方丸子余额不足，请充值后重试。')
      if (code === 'invalid_size') throw new Error('图片尺寸无效，请用像素宽x高。')
      if (code === 'invalid_reference_image')
        throw new Error('无法读取参考图，请检查图片文件及格式。')
      if (code === 'invalid_transparency') throw new Error('透明背景需要 PNG 输出格式。')
      if (code === 'model_not_found') throw new Error('当前没有可用的生图模型，请联系管理员。')
      throw new Error(
        isProviderFailureCode(code)
          ? providerFailureMessage(code)
          : '生图请求无效，请检查输入参数。'
      )
    }
    const parsed = resultSchema.safeParse(data)
    if (
      response?.status === 200 &&
      parsed.success &&
      parsed.data.ncurator.requestId === requestId
    ) {
      const { image, ncurator } = parsed.data
      if (!ncurator.deliveryRequired) await applyImageBilling(scope, ncurator, scope.session)
      return { ...image, deliveryRequired: ncurator.deliveryRequired }
    }
    const status = await imageRecovery(scope, requestId, signal).catch(() => undefined)
    signal.throwIfAborted()
    if (status?.status === 'not_found' && !timedOut && !retried && !response) {
      retried = true
      continue
    }
    const charged = status?.status === 'settled' && status.feeDecision === 'charge'
    const reason = charged
      ? '本次生图已计费，成品未送达'
      : status?.status === 'settled'
        ? '本次生图未计费，未收到成品'
        : '未收到成品，请在模型使用记录中核对扣费状态'
    throw new Error(`${reason}（请求号 ${requestId}）。`)
  }
}
