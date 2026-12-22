/**
 * Run 用时拆分规则：不足一分钟只显示秒，达到一小时用小时展示，其他保持分钟+秒。
 * 文案由 Renderer 按本地化键拼装，这里只负责数值与单位分档。
 */

export type RunElapsedParts = {
  hours: number
  minutes: number
  seconds: number
}

export const describeRunElapsed = (milliseconds: number): RunElapsedParts => {
  const elapsedSeconds = Math.max(0, Math.floor(milliseconds / 1000))
  return {
    hours: Math.floor(elapsedSeconds / 3600),
    minutes: Math.floor((elapsedSeconds % 3600) / 60),
    seconds: elapsedSeconds % 60
  }
}