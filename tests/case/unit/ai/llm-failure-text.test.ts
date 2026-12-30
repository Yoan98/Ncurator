import { describe, expect, it } from 'vitest'
import { presentRunFailureText } from '../../../../src/shared/llmFailureText'

describe('presentRunFailureText', () => {
  it('hides legacy billing copy without obscuring actual failure details', () => {
    expect(presentRunFailureText('上游连接中断，回答未完整接收。本次未计费。')).toBe(
      '上游连接中断，回答未完整接收。'
    )
    expect(presentRunFailureText('模型本次没有返回可用内容。本次已计费。')).toBe(
      '模型本次没有返回可用内容。'
    )
    expect(presentRunFailureText('计费状态待确认。')).toBe('')
    expect(presentRunFailureText('费用处理中')).toBe('请求处理中')
    expect(presentRunFailureText('CubeBun账户有未付费用，请充值后再试。')).toBe('请充值后再试。')
    expect(presentRunFailureText('余额不足，请充值或缩短本次上下文。')).toBe(
      '余额不足，请充值或缩短本次上下文。'
    )
  })
})
