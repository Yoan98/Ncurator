import { describe, expect, it } from 'vitest'
import { describeRunElapsed } from '../../../../src/shared/workbench/runDuration'

describe('run duration formatting parts', () => {
  it('shows seconds only under one minute', () => {
    expect(describeRunElapsed(0)).toEqual({ hours: 0, minutes: 0, seconds: 0 })
    expect(describeRunElapsed(59_999)).toEqual({ hours: 0, minutes: 0, seconds: 59 })
  })

  it('keeps minutes and seconds under one hour', () => {
    expect(describeRunElapsed(60_000)).toEqual({ hours: 0, minutes: 1, seconds: 0 })
    expect(describeRunElapsed(59 * 60_000 + 59_000)).toEqual({
      hours: 0,
      minutes: 59,
      seconds: 59
    })
  })

  it('switches to hours at exactly 60 minutes', () => {
    expect(describeRunElapsed(60 * 60 * 1000)).toEqual({ hours: 1, minutes: 0, seconds: 0 })
    expect(describeRunElapsed(60 * 60 * 1000 + 30_500)).toEqual({
      hours: 1,
      minutes: 0,
      seconds: 30
    })
    expect(describeRunElapsed(90 * 60_000 + 5_000)).toEqual({
      hours: 1,
      minutes: 30,
      seconds: 5
    })
  })

  it('rolls minutes over when seconds pass another hour', () => {
    expect(describeRunElapsed(60 * 60_000 + 59 * 60_000 + 59_000)).toEqual({
      hours: 1,
      minutes: 59,
      seconds: 59
    })
    expect(describeRunElapsed(2 * 60 * 60_000 + 1_000)).toEqual({
      hours: 2,
      minutes: 0,
      seconds: 1
    })
  })

  it('never returns negative parts', () => {
    expect(describeRunElapsed(-5_000)).toEqual({ hours: 0, minutes: 0, seconds: 0 })
  })
})