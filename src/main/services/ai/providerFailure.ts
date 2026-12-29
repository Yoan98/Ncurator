import { presentRunFailureText } from '../../../shared/llmFailureText'
import { LlmProviderError, type LlmBillingStatus, type LlmProviderDiagnostics } from './errors'

export type ProviderFailureCode =
  | 'upstream_timeout'
  | 'upstream_interrupted'
  | 'upstream_error'
  | 'upstream_quota_exhausted'
  | 'upstream_auth_failed'
  | 'upstream_rate_limited'
  | 'incomplete'
  | 'timeout'
  | 'client_disconnected'
  | 'not_sent'
  | 'model_concurrency_limited'
  | 'balance_insufficient'
  | 'payment_required'
  | 'settlement_in_progress'
  | 'settlement_pending'
  | 'unauthorized'
  | 'access_token_expired'
  | 'model_not_found'
  | 'context_limit'
  | 'image_not_supported'
  | 'invalid_request'
  | 'invalid_output'
  | 'content_filter'
  | 'output_truncated'
  | 'failed'
  | 'unavailable'
  | 'conflict'
  | 'not_found'

type FailureCopy = {
  title: string
  detail: string
  retryable: boolean
}

const FAILURES: Record<ProviderFailureCode, FailureCopy> = {
  // 服务端 180 秒未收到上游任何业务帧时返回 upstream_timeout（比桌面 240 秒空闲兜底更先到）。
  upstream_timeout: {
    title: '上游模型超时',
    detail: '上游模型超时未返回。',
    retryable: true
  },
  upstream_interrupted: {
    title: '这次没完成，请重试',
    detail: '上游连接中断，回答未完整接收。',
    retryable: true
  },
  upstream_error: {
    title: '上游模型服务出错',
    detail: '上游模型服务出错。',
    retryable: true
  },
  upstream_quota_exhausted: {
    title: '上游模型额度不足',
    detail: '上游模型账户额度不足，请稍后再试。',
    retryable: false
  },
  upstream_auth_failed: {
    title: '上游模型鉴权失败',
    detail: '上游模型鉴权失败，CubeBun服务暂时不可用。',
    retryable: false
  },
  upstream_rate_limited: {
    title: '上游模型限流',
    detail: '上游模型请求过多，请稍后再试。',
    retryable: true
  },
  incomplete: {
    title: '这次没完成，请重试',
    detail: '与CubeBun服务的连接意外中断，回答未完整接收。',
    retryable: true
  },
  // 桌面兜底：AI_LLM_CALL_IDLE_TIMEOUT_MS=240 秒无任何输出时触发，必须大于服务端 180 秒空闲超时。
  timeout: {
    title: '模型响应超时',
    detail: '连续 4 分钟未收到模型输出，已中断。',
    retryable: true
  },
  client_disconnected: {
    title: '请求已取消',
    detail: '连接已断开。',
    retryable: false
  },
  not_sent: {
    title: '请求未发送',
    detail: '本次请求未发送到上游。',
    retryable: false
  },
  model_concurrency_limited: {
    title: '模型请求排队中',
    detail: 'CubeBun模型正在处理较多请求，请稍后再试。',
    retryable: true
  },
  balance_insufficient: {
    title: '余额不足',
    detail: '余额不足，请充值或缩短本次上下文。',
    retryable: false
  },
  payment_required: {
    title: '需要充值',
    detail: '请充值后再试。',
    retryable: false
  },
  settlement_in_progress: {
    title: '请求处理中',
    detail: '上一条请求仍在处理，请稍后再试。',
    retryable: true
  },
  settlement_pending: {
    title: '请求处理中',
    detail: '这次请求仍在处理，请稍后再试。',
    retryable: true
  },
  unauthorized: {
    title: '登录已失效',
    detail: 'CubeBun账户登录已失效，请重新登录。',
    retryable: false
  },
  access_token_expired: {
    title: '登录已失效',
    detail: 'CubeBun账户登录已失效，请重新登录。',
    retryable: false
  },
  model_not_found: {
    title: '模型不可用',
    detail: '该CubeBun模型已不可用，请重新选择。',
    retryable: false
  },
  context_limit: {
    title: '上下文超限',
    detail: '本次上下文超过模型限制，请缩短后重试。',
    retryable: false
  },
  image_not_supported: {
    title: '不支持图片输入',
    detail: '当前模型不支持图片输入。',
    retryable: false
  },
  invalid_request: {
    title: '请求参数无效',
    detail: '请求参数不符合要求，请调整后重试。',
    retryable: false
  },
  invalid_output: {
    title: '模型返回内容不完整',
    detail: '模型本次没有返回可用内容。',
    retryable: true
  },
  content_filter: {
    title: '内容安全拦截',
    detail: '本次请求被模型内容安全策略拦截，无法继续。',
    retryable: false
  },
  output_truncated: {
    title: '输出达到上限',
    detail: '本次回答达到输出上限，内容未完整接收。',
    retryable: false
  },
  failed: {
    title: '模型调用失败',
    detail: 'CubeBun模型调用失败，请稍后再试。',
    retryable: true
  },
  unavailable: {
    title: '服务暂不可用',
    detail: 'CubeBun模型服务暂不可用。',
    retryable: true
  },
  conflict: {
    title: '请求状态冲突',
    detail: '本次请求状态冲突，请重试。',
    retryable: true
  },
  not_found: {
    title: '请求不存在',
    detail: '未找到该模型或请求。',
    retryable: false
  }
}

export const isProviderFailureCode = (value: unknown): value is ProviderFailureCode =>
  typeof value === 'string' && Object.hasOwn(FAILURES, value)

export const providerFailureTitle = (code?: string): string | undefined =>
  isProviderFailureCode(code) ? FAILURES[code].title : undefined

/** Normalize an HTTP failure from either the managed gateway or a custom provider. */
export const providerFailureCodeForHttp = (status?: number, message?: string): ProviderFailureCode | undefined => {
  if (status === 401) return 'upstream_auth_failed'
  if (status === 402) return 'upstream_quota_exhausted'
  if (status === 403) {
    return /quota|balance|insufficient|额度|余额/i.test(message ?? '')
      ? 'upstream_quota_exhausted' : 'upstream_auth_failed'
  }
  if (status === 429) return 'upstream_rate_limited'
  if (status !== undefined && status >= 500) return 'upstream_error'
  return undefined
}

export const providerFailureMessage = (code: ProviderFailureCode): string => FAILURES[code].detail

export const providerFailure = (code: ProviderFailureCode,
  options: {
    billing?: LlmBillingStatus
    status?: number
    cause?: unknown
    retryable?: boolean
    diagnostics?: LlmProviderDiagnostics
    /** Compact, user-readable facts appended to the stable detail. */
    messageSuffix?: string
  } = {}): LlmProviderError =>
  new LlmProviderError({
    providerCode: code,
    message: presentRunFailureText(providerFailureMessage(code) + (options.messageSuffix ?? '')),
    retryable: options.retryable ?? FAILURES[code].retryable,
    billing: options.billing,
    httpStatus: options.status,
    diagnostics: options.diagnostics,
    cause: options.cause
  })
