import type { Rate } from '../../ai/human/tools/videoEditing/toolSchemas'
import type { Clip } from './recipe'
export function rateAt(rate: Rate, x: number): number {
  if (typeof rate === 'number') return rate
  const i = rate.findIndex((k) => k.sourceOffset > x)
  if (i < 1) return (i === 0 ? rate[0] : rate[rate.length - 1]).rate
  const a = rate[i - 1],
    b = rate[i]
  return a.rate + ((b.rate - a.rate) * (x - a.sourceOffset)) / (b.sourceOffset - a.sourceOffset)
}
// Integral of 1/rate over a linear source-speed segment.
export function playTime(rate: Rate, x: number): number {
  if (typeof rate === 'number') return x / rate
  let elapsed = 0
  for (let i = 0; i < rate.length; i++) {
    const a = rate[i],
      b = rate[i + 1],
      width = Math.min(x, b?.sourceOffset ?? x) - a.sourceOffset
    if (width <= 0) break
    const slope = b ? (b.rate - a.rate) / (b.sourceOffset - a.sourceOffset) : 0
    elapsed +=
      Math.abs(slope) < 1e-12 ? width / a.rate : Math.log1p((width * slope) / a.rate) / slope
  }
  return elapsed
}
export function localTime(c: Clip, source: number): number {
  const offset = source - c.sourceRange.start
  const t = playTime(c.rate, Math.max(0, offset))
  return c.reverse ? c.duration - t : t
}
export function sourceTime(c: Clip, local: number): number {
  if (c.freezeAt !== undefined) return c.freezeAt
  const length = c.sourceRange.end - c.sourceRange.start,
    cycle = playTime(c.rate, length)
  let t = Math.max(0, local)
  if (c.mix?.loop) t = (t + (c.loopOffset ?? 0)) % cycle
  if (c.reverse) t = Math.max(0, cycle - t)
  if (typeof c.rate === 'number') return c.sourceRange.start + Math.min(length, t * c.rate)
  let low = 0,
    high = length
  for (let i = 0; i < 40; i++) {
    const mid = (low + high) / 2
    if (playTime(c.rate, mid) < t) low = mid
    else high = mid
  }
  return c.sourceRange.start + (high + low) / 2
}
export function cropRate(rate: Rate, from: number, to: number): Rate {
  if (typeof rate === 'number') return rate
  return [
    { sourceOffset: 0, rate: rateAt(rate, from) },
    ...rate
      .filter((k) => k.sourceOffset > from && k.sourceOffset < to)
      .map((k) => ({ ...k, sourceOffset: k.sourceOffset - from })),
    { sourceOffset: to - from, rate: rateAt(rate, to) }
  ]
}
