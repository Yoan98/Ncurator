import { describe, expect, it } from 'vitest'
import {
  measureTimelineJumpSpacerPx,
  measureTimelinePinScrollTop
} from '../../../../src/shared/workbench/messageTimeline'

describe('timelineJumpScroll', () => {
  for (const { title, scrollTop, scrollHeight, targetTop, currentSpacerPx, expected } of [
    {
      title: 'adds just enough spacer when the target cannot pin without it',
      scrollTop: 0,
      scrollHeight: 1000,
      targetTop: 600,
      currentSpacerPx: 0,
      expected: 400
    },
    {
      title: 'needs no spacer when trailing content already fills the viewport',
      scrollTop: 0,
      scrollHeight: 4000,
      targetTop: 120,
      currentSpacerPx: 0,
      expected: 0
    },
    {
      title: 'replaces an existing spacer instead of stacking it',
      scrollTop: 600,
      scrollHeight: 1400,
      targetTop: 0,
      currentSpacerPx: 400,
      expected: 400
    }
  ]) {
    it(title, () => {
      expect(
        measureTimelineJumpSpacerPx({
          scrollTop,
          scrollHeight,
          clientHeight: 800,
          targetTop,
          scrollerTop: 0,
          currentSpacerPx
        })
      ).toBe(expected)
    })
  }

  it('pins using the current viewport offset', () => {
    expect(
      measureTimelinePinScrollTop({
        scrollTop: 240,
        targetTop: 80,
        scrollerTop: 40
      })
    ).toBe(280)
  })

  it('needs more spacer to pin the latest day than an earlier day', () => {
    const latestDay = measureTimelineJumpSpacerPx({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 800,
      targetTop: 600,
      scrollerTop: 0,
      currentSpacerPx: 0
    })
    const earlierDay = measureTimelineJumpSpacerPx({
      scrollTop: 0,
      scrollHeight: 1000,
      clientHeight: 800,
      targetTop: 120,
      scrollerTop: 0,
      currentSpacerPx: 0
    })
    expect(latestDay).toBeGreaterThan(earlierDay)
  })
})
