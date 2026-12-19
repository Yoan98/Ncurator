import { describe, expect, it } from 'vitest'
import { LlmOutputError, LlmProviderError } from '../../../../src/main/services/ai/errors'
import {
  ManagedAdmissionRejection,
  classifyLlmErrorKind,
  classifyLlmRetry,
  classifyManagedLlmRetry
} from '../../../../src/main/services/ai/llmRetry'

describe('ai unit llm error classification', () => {
  it('classifies response_format unavailable errors as unknown (no capability fallback)', () => {
    expect(
      classifyLlmErrorKind({
        status: 400,
        response: {
          status: 400,
          data: {
            error: {
              param: 'response_format',
              message: 'This response_format type is unavailable now'
            }
          }
        }
      })
    ).toBe('unknown')
  })

  it('retries client-owned failures regardless of billing but keeps settlement states non-replayable', () => {
    expect(classifyManagedLlmRetry(new LlmProviderError({
      message: '上游模型超时未返回。本次未计费。', providerCode: 'upstream_timeout', retryable: true, billing: 'waived'
    }))).toMatchObject({ retryable: true })
    expect(classifyManagedLlmRetry(new LlmProviderError({
      message: '上游模型超时未返回。本次已计费。', providerCode: 'upstream_timeout', retryable: true, billing: 'charged'
    }))).toMatchObject({ retryable: true })
    expect(classifyManagedLlmRetry(new LlmProviderError({
      message: '模型本次没有返回可用内容。本次已计费。', providerCode: 'invalid_output', retryable: true, billing: 'charged'
    }))).toMatchObject({ retryable: true })
    expect(classifyManagedLlmRetry(new LlmProviderError({
      message: '本次费用仍在处理。', providerCode: 'settlement_pending', retryable: true
    }))).toMatchObject({ retryable: false })
    expect(classifyManagedLlmRetry(new LlmProviderError({
      message: '上一笔费用仍在处理，请稍后再试。', providerCode: 'settlement_in_progress', retryable: true
    }))).toMatchObject({ retryable: false })
    expect(classifyManagedLlmRetry(new LlmProviderError({
      message: '上游模型账户额度不足，请稍后再试。', providerCode: 'upstream_quota_exhausted', retryable: false
    }))).toMatchObject({ retryable: false })
    expect(classifyManagedLlmRetry(new LlmProviderError({
      message: '上游连接中断，回答未完整接收。本次未计费。', providerCode: 'upstream_interrupted', retryable: false, billing: 'waived'
    }))).toMatchObject({ retryable: false })
  })

  it('decides retryability without choosing a wait, leaving the fixed interval to the retry loop', () => {
    const transport = new LlmProviderError({
      message: '与馆长服务的连接意外中断，回答未完整接收。',
      providerCode: 'incomplete',
      retryable: true,
      diagnostics: { transport: true }
    })
    for (const error of [
      { status: 429, response: { status: 429, data: { error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded' } } } },
      { status: 503, code: 'resource_exhausted' }
    ]) {
      expect(Object.keys(classifyLlmRetry(error)).sort()).toEqual(['message', 'retryable'])
      expect(classifyLlmRetry(error).retryable).toBe(true)
      // The generic classifier never replays a managed call; only the adapter opts in.
      expect(classifyManagedLlmRetry(error).retryable).toBe(false)
    }
    for (const rejection of [
      new ManagedAdmissionRejection('model_concurrency_limited', '模型请求排队中'),
      new ManagedAdmissionRejection('settlement_in_progress', '请求处理中')
    ]) {
      expect(classifyManagedLlmRetry(rejection)).toEqual({ retryable: true, message: rejection.message })
      expect(Object.keys(classifyManagedLlmRetry(rejection)).sort()).toEqual(['message', 'retryable'])
    }
    expect(classifyManagedLlmRetry(transport)).toMatchObject({ retryable: true })
    expect(Object.keys(classifyManagedLlmRetry(transport)).sort()).toEqual(['message', 'retryable'])
    expect(Object.keys(classifyLlmRetry(transport)).sort()).toEqual(['message', 'retryable'])
  })

  it('classifies insufficient balance errors as fatal', () => {
    expect(
      classifyLlmErrorKind({
        status: 402,
        response: {
          status: 402,
          data: {
            error: {
              code: 'insufficient_balance',
              message: 'Insufficient Balance'
            }
          }
        }
      })
    ).toBe('fatal')
  })

  it('classifies invalid api key errors as fatal', () => {
    expect(
      classifyLlmErrorKind({
        status: 401,
        response: {
          status: 401,
          data: {
            error: {
              code: 'invalid_api_key',
              message: 'Incorrect API key provided'
            }
          }
        }
      })
    ).toBe('fatal')
  })

  it('classifies rate limit errors as retryable', () => {
    expect(
      classifyLlmErrorKind({
        status: 429,
        response: {
          status: 429,
          data: {
            error: {
              code: 'rate_limit_exceeded',
              message: 'Rate limit exceeded'
            }
          }
        }
      })
    ).toBe('retryable')
  })

  it('classifies 502 as retryable regardless of body text', () => {
    expect(
      classifyLlmErrorKind({
        status: 502,
        response: {
          status: 502,
          data: {
            error: {
              message: 'upstream failed: response_format is not supported'
            }
          }
        }
      })
    ).toBe('retryable')
  })

  it('classifies our call timeout via TIMEOUT code as retryable', () => {
    expect(
      classifyLlmErrorKind(Object.assign(new Error('llm_call_timeout'), { code: 'TIMEOUT' }))
    ).toBe('retryable')
  })

  it('classifies SDK connection errors via constructor name as retryable', () => {
    class APIConnectionError extends Error {
      constructor() {
        super('Connection error.')
        this.name = 'Error'
      }
    }
    const error = new APIConnectionError()
    expect(classifyLlmErrorKind(error)).toBe('retryable')
    expect(classifyLlmRetry(error)).toEqual({ retryable: true, message: error.message })
  })

  it('classifies wrapped SDK connection errors via cause as retryable', () => {
    class APIConnectionError extends Error {
      constructor() {
        super('Connection error.')
        this.name = 'Error'
      }
    }
    expect(classifyLlmErrorKind(new Error('wrapper', { cause: new APIConnectionError() }))).toBe(
      'retryable'
    )
  })

  it('classifies LangChain TimeoutError name as retryable', () => {
    const error = new Error('Request timed out.')
    error.name = 'TimeoutError'
    expect(classifyLlmErrorKind(error)).toBe('retryable')
    expect(classifyLlmRetry(error)).toEqual({ retryable: true, message: error.message })
  })

  it('classifies unwrapped SDK connection timeout via constructor name as retryable', () => {
    class APIConnectionTimeoutError extends Error {
      constructor() {
        super('Request timed out.')
        this.name = 'Error'
      }
    }
    expect(classifyLlmErrorKind(new APIConnectionTimeoutError())).toBe('retryable')
  })

  it('classifies unknown status errors as unknown', () => {
    expect(
      classifyLlmErrorKind({
        status: 404,
        response: {
          status: 404,
          data: {
            error: {
              code: 'ModelNotOpen',
              type: 'Not Found',
              message: 'The selected model is not activated'
            }
          }
        }
      })
    ).toBe('unknown')
  })

  it('does not treat connection or timeout copy as retryable without type signals', () => {
    expect(classifyLlmErrorKind(new Error('network socket disconnected unexpectedly'))).toBe(
      'unknown'
    )
    expect(classifyLlmErrorKind(new Error('Connection error.'))).toBe('unknown')
    expect(classifyLlmErrorKind(new Error('Request timed out.'))).toBe('unknown')
  })

  it('does not treat balance copy as fatal without status or provider code', () => {
    expect(classifyLlmErrorKind(new Error('Insufficient Balance'))).toBe('unknown')
  })

  it('does not treat 409 as retryable', () => {
    expect(
      classifyLlmErrorKind({
        status: 409,
        response: { status: 409, data: { error: { message: 'conflict' } } }
      })
    ).toBe('unknown')
  })

  it('does not retry unknown or fatal errors via classifyLlmRetry', () => {
    expect(
      classifyLlmRetry({
        status: 402,
        response: {
          status: 402,
          data: { error: { code: 'insufficient_balance', message: 'Insufficient Balance' } }
        }
      }).retryable
    ).toBe(false)
    expect(classifyLlmRetry(new Error('weird opaque failure')).retryable).toBe(false)
  })

  it('retries 429/503 via classifyLlmRetry', () => {
    expect(
      classifyLlmRetry({
        status: 429,
        response: {
          status: 429,
          data: { error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded' } }
        }
      }).retryable
    ).toBe(true)
    expect(
      classifyLlmRetry({
        status: 503,
        response: { status: 503, data: { error: { message: 'service unavailable' } } }
      }).retryable
    ).toBe(true)
  })

  it('classifies 429 rate limits and capacity provider codes as retryable regardless of attempt', () => {
    const error = {
      status: 429,
      response: {
        status: 429,
        data: { error: { code: 'rate_limit_exceeded', message: 'Rate limit exceeded' } }
      }
    }
    expect(classifyLlmRetry(error)).toEqual({ retryable: true, message: 'Rate limit exceeded' })
  })

  it('never retries an unverified or admitted managed call through the model retry loop', () => {
    const errors = [
      new DOMException('timed out', 'TimeoutError'),
      new TypeError('fetch failed'),
      new LlmProviderError({ message: 'upstream rate limit', httpStatus: 429, providerCode: 'rate_limit_exceeded' }),
      new LlmProviderError({ message: 'unverified limit', httpStatus: 429, providerCode: 'model_concurrency_limited' }),
      new LlmProviderError({ message: 'permit lost', httpStatus: 503, providerCode: 'lookup_required' }),
      new LlmProviderError({ message: 'settlement pending', providerCode: 'settlement_pending' }),
      new LlmProviderError({ message: 'expired before admission', httpStatus: 401, providerCode: 'access_token_expired' }),
      new LlmOutputError({ message: 'incomplete output', retryable: true })
    ]
    for (const error of errors) {
      expect(classifyManagedLlmRetry(error)).toEqual({ retryable: false, message: error.message })
    }
    expect(classifyLlmRetry(errors[0]).retryable).toBe(true)
    expect(classifyLlmRetry(errors[2]).retryable).toBe(true)
    expect(classifyLlmRetry(errors[4]).retryable).toBe(true)
    expect(classifyLlmRetry(errors[7]).retryable).toBe(true)
  })

  it('classifies resource_exhausted as retryable without choosing a wait', () => {
    const error = Object.assign(new Error('ResourceExhausted'), {
      status: 503,
      code: 'resource_exhausted'
    })
    expect(classifyLlmRetry(error)).toEqual({ retryable: true, message: 'ResourceExhausted' })
  })

  it.each(['model_concurrency_limited', 'settlement_in_progress'] as const)(
    'retries a verified pre-admission %s rejection with its own message',
    (code) => {
      const message = code === 'model_concurrency_limited' ? '模型请求排队中' : '请求处理中'
      const rejection = new ManagedAdmissionRejection(code, message)
      expect(rejection).toMatchObject({
        name: 'ManagedAdmissionRejection',
        providerCode: code,
        httpStatus: code === 'model_concurrency_limited' ? 429 : 409,
        retryable: true,
        message
      })
      expect(classifyManagedLlmRetry(rejection)).toEqual({ retryable: true, message })

      // Only the adapter creates this type after it has read the gateway's explicit rejection.
      // The generic classifier still follows HTTP status (429 retries, 409 does not).
      expect(classifyLlmRetry(rejection).retryable).toBe(code === 'model_concurrency_limited')
      // A post-admission settlement state must never become retryable just by changing the error class.
      if (code === 'settlement_in_progress') {
        expect(classifyManagedLlmRetry(new LlmProviderError({
          message, httpStatus: rejection.httpStatus, providerCode: code, retryable: true
        }))).toEqual({ retryable: false, message })
      }
    }
  )

  it('reclassifies LlmProviderError instead of trusting its retryable stamp', () => {
    const stampedRetryable = new LlmProviderError({
      message: 'Insufficient Balance',
      httpStatus: 402,
      providerCode: 'insufficient_balance',
      retryable: true
    })
    expect(classifyLlmRetry(stampedRetryable).retryable).toBe(false)

    const stampedFatalButRetryableStatus = new LlmProviderError({
      message: 'temporarily unavailable',
      httpStatus: 503,
      retryable: false
    })
    expect(classifyLlmRetry(stampedFatalButRetryableStatus).retryable).toBe(true)
  })

  it('retries LlmOutputError only when it is marked retryable', () => {
    expect(
      classifyLlmRetry(
        new LlmOutputError({
          message: '模型返回内容无法解析。',
          rawText: 'not json'
        })
      ).retryable
    ).toBe(false)
    expect(
      classifyLlmRetry(
        new LlmOutputError({
          message: '模型返回内容无法解析。',
          rawText: 'not json',
          retryable: true
        })
      ).retryable
    ).toBe(true)
  })

  it('does not retry AbortError or ModelAbortError', () => {
    const abortError = new Error('This operation was aborted')
    abortError.name = 'AbortError'
    expect(classifyLlmRetry(abortError).retryable).toBe(false)

    const modelAbort = new Error('aborted')
    modelAbort.name = 'ModelAbortError'
    expect(classifyLlmRetry(modelAbort).retryable).toBe(false)
  })

  it('does not treat aborted copy without cancel name or code as cancelled retry skip', () => {
    expect(classifyLlmRetry(new Error('aborted')).retryable).toBe(false)
    expect(classifyLlmErrorKind(new Error('aborted'))).toBe('unknown')
  })
})
