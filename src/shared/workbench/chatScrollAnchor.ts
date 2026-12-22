/**
 * 消息区跟随与阅读位置（锚点）规则。纯函数放 shared，便于 unit 直接验证。
 * 锚点是「某条消息节点顶部相对滚动视口顶部的像素偏移」，不使用裸 scrollTop：
 * 图片加载、过程区展开、窗口宽度变化都会改变内容高度，裸 scrollTop 会漂移。
 */

export type ChatScrollAnchor =
  | { atBottom: true }
  | { atBottom: false; messageId: string; offsetPx: number; timestamp: number }

export const AT_BOTTOM_SCROLL_ANCHOR: ChatScrollAnchor = { atBottom: true }

/** 距滚动底 ≤1px 才算真正到底；不能用几十像素的容差，否则用户小幅上滚就被拉回底部。 */
export const SCROLL_BOTTOM_PIN_EPSILON = 1
/** 一次滚动事件里 scrollTop 回退超过该值，视为用户主动上滚。 */
export const SCROLL_UP_EPSILON = 0.5

export const distanceToScrollBottom = (input: {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}): number => input.scrollHeight - input.scrollTop - input.clientHeight

export const isAtScrollBottom = (distance: number): boolean =>
  distance <= SCROLL_BOTTOM_PIN_EPSILON

/** 真正的底部优先：内容收缩把 scrollTop 夹回底部时不应被当成上滚。 */
export const resolveFollowAfterScroll = (input: {
  following: boolean
  movedUp: boolean
  distanceToBottom: number
}): boolean => {
  if (isAtScrollBottom(input.distanceToBottom)) return true
  if (input.movedUp) return false
  return input.following
}

/** 把锚点消息重新对齐到记录的视口偏移，结果夹在合法滚动范围内。 */
export const scrollTopForAnchor = (input: {
  scrollTop: number
  currentOffsetPx: number
  anchorOffsetPx: number
  maxScrollTop: number
}): number =>
  Math.max(
    0,
    Math.min(
      Math.max(0, input.maxScrollTop),
      input.scrollTop + input.currentOffsetPx - input.anchorOffsetPx
    )
  )

/**
 * 选视口内第一条已露出的消息作锚点（按其顶部相对视口顶部的偏移对齐）。
 * 都已滚出视口（停在底部阅读留白）时取最后一条，保留负偏移，仍能还原。
 * items 需要按 DOM 顺序给出；空列表返回 null，由调用方回退。
 */
export const pickScrollAnchorMessageId = (input: {
  items: ReadonlyArray<{ id: string; top: number; bottom: number }>
  viewportTop: number
}): { id: string; offsetPx: number } | null => {
  for (const item of input.items) {
    if (item.bottom <= input.viewportTop + 0.5) continue
    return { id: item.id, offsetPx: item.top - input.viewportTop }
  }
  const last = input.items.at(-1)
  return last ? { id: last.id, offsetPx: last.top - input.viewportTop } : null
}

/** 锚点比当前已加载的更早时，是否需要继续向后端取更早一页。 */
export const shouldLoadOlderForAnchor = (input: {
  anchorTimestamp: number
  earliestLoadedTimestamp: number
  hasMoreBefore: boolean
  pagesLoaded: number
  maxPages: number
}): boolean =>
  input.hasMoreBefore &&
  input.pagesLoaded < input.maxPages &&
  // 目标不在当前页时，与最早消息同一毫秒的目标仍可能在更早一页，用 <= 再取一页。
  input.anchorTimestamp <= input.earliestLoadedTimestamp