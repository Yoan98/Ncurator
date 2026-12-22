import { describe, expect, it } from 'vitest'
import {
  AT_BOTTOM_SCROLL_ANCHOR,
  distanceToScrollBottom,
  isAtScrollBottom,
  pickScrollAnchorMessageId,
  resolveFollowAfterScroll,
  scrollTopForAnchor,
  shouldLoadOlderForAnchor
} from '../../../../src/shared/workbench/chatScrollAnchor'

describe('chat scroll anchor', () => {
  it('treats only a real bottom (within 1px) as pinned', () => {
    expect(distanceToScrollBottom({ scrollTop: 920, scrollHeight: 2000, clientHeight: 800 })).toBeGreaterThan(0)
    expect(isAtScrollBottom(0)).toBe(true)
    expect(isAtScrollBottom(1)).toBe(true)
    expect(isAtScrollBottom(1.5)).toBe(false)
    expect(AT_BOTTOM_SCROLL_ANCHOR.atBottom).toBe(true)
  })

  it('keeps following while content grows at the bottom', () => {
    // 内容长高时 scrollHeight 增加、scrollTop 不变：距离变大但用户没有离开。
    expect(
      resolveFollowAfterScroll({ following: true, movedUp: false, distanceToBottom: 240 })
    ).toBe(true)
  })

  it('stops following on any real user scroll up, however small', () => {
    expect(
      resolveFollowAfterScroll({ following: true, movedUp: true, distanceToBottom: 2000 })
    ).toBe(false)
    expect(
      resolveFollowAfterScroll({ following: false, movedUp: true, distanceToBottom: 30 })
    ).toBe(false)
  })

  it('resumes following only when the user actually returns to the bottom or scrolls down to it', () => {
    expect(
      resolveFollowAfterScroll({ following: false, movedUp: false, distanceToBottom: 0 })
    ).toBe(true)
    expect(
      resolveFollowAfterScroll({ following: false, movedUp: false, distanceToBottom: 0.5 })
    ).toBe(true)
    expect(
      resolveFollowAfterScroll({ following: false, movedUp: false, distanceToBottom: 12 })
    ).toBe(false)
  })

  it('picks the first visible message as anchor and preserves its viewport offset', () => {
    const items = [
      { id: 'm1', top: -400, bottom: -100 },
      { id: 'm2', top: 40, bottom: 180 },
      { id: 'm3', top: 260, bottom: 600 }
    ]
    expect(pickScrollAnchorMessageId({ items, viewportTop: 100 })).toEqual({
      id: 'm2',
      offsetPx: -60
    })
  })

  it('falls back to the last mounted message when all scrolled above the viewport (bottom reading whitespace)', () => {
    const items = [
      { id: 'm1', top: -600, bottom: -300 },
      { id: 'm2', top: -200, bottom: 0 }
    ]
    expect(pickScrollAnchorMessageId({ items, viewportTop: 1000 })).toEqual({
      id: 'm2',
      offsetPx: -1200
    })
    expect(pickScrollAnchorMessageId({ items: [], viewportTop: 1000 })).toBeNull()
  })

  it('realigns the anchor to its original offset after content height changes', () => {
    // 目标消息本来在视口顶上方 60px；当前已滑到视口顶 24px。
    expect(
      scrollTopForAnchor({
        scrollTop: 400,
        currentOffsetPx: 24,
        anchorOffsetPx: -60,
        maxScrollTop: 3000
      })
    ).toBe(484)
  })

  it('clamps the alignment to valid scroll range', () => {
    expect(
      scrollTopForAnchor({
        scrollTop: 0,
        currentOffsetPx: -300,
        anchorOffsetPx: 50,
        maxScrollTop: 1000
      })
    ).toBe(0)
    expect(
      scrollTopForAnchor({
        scrollTop: 990,
        currentOffsetPx: 200,
        anchorOffsetPx: 0,
        maxScrollTop: 1000
      })
    ).toBe(1000)
  })

  it('walks older pages when the anchor is earlier than the loaded window, within a cap', () => {
    const base = {
      anchorTimestamp: 100,
      earliestLoadedTimestamp: 500,
      hasMoreBefore: true,
      pagesLoaded: 0,
      maxPages: 40
    }
    expect(shouldLoadOlderForAnchor(base)).toBe(true)
    // 同一毫秒的目标仍可能在更早一页；继续取直到找到为止。
    expect(
      shouldLoadOlderForAnchor({ ...base, anchorTimestamp: 500, earliestLoadedTimestamp: 500 })
    ).toBe(true)
    expect(
      shouldLoadOlderForAnchor({ ...base, anchorTimestamp: 900, earliestLoadedTimestamp: 500 })
    ).toBe(false)
    expect(shouldLoadOlderForAnchor({ ...base, hasMoreBefore: false })).toBe(false)
    expect(shouldLoadOlderForAnchor({ ...base, pagesLoaded: 40 })).toBe(false)
  })
})