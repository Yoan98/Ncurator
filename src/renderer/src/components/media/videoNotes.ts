import type { VideoFeedbackNode } from '../../../../shared/types'

export const VIDEO_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]
export type Mark = NonNullable<VideoFeedbackNode['geometry']>[number] & { text: string }
export type Range = NonNullable<VideoFeedbackNode['range']>
export type Note = { id: string; time: number; text: string; marks: Mark[]; range?: Range }
export type Segment = Note & { range: Range }
export type RangeAction = 'start' | 'end' | 'move'

export const fromNode = (node: VideoFeedbackNode): Note => ({
  id: node.id,
  time: node.timeSeconds,
  range: node.range,
  text: node.frameText || '',
  marks: (node.geometry || []).map((mark) => ({
    ...mark,
    text: node.annotations.find((item) => item.number === mark.number)?.text || ''
  }))
})
export const newNote = (time: number): Note => ({
  id: crypto.randomUUID(),
  time,
  text: '',
  marks: []
})
export const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value))

export function clock(seconds: number, precise = true): string {
  const ticks = Math.round(seconds * 100)
  const two = (value: number) => String(value).padStart(2, '0')
  return (
    two(Math.floor(ticks / 6000)) +
    ':' +
    two(Math.floor(ticks / 100) % 60) +
    (precise ? '.' + two(ticks % 100) : '')
  )
}

export function inRange(time: number, range: Range, fps: number): number {
  // The out point is exclusive, including when the selection is just one frame.
  return clamp(time, range.startSeconds, range.endSeconds - 1 / fps)
}

export function startSegment(time: number, duration: number, fps: number): Segment {
  const startSeconds = Math.max(0, Math.min(time, duration - 1))
  const range = { startSeconds, endSeconds: Math.min(duration, startSeconds + 3) }
  return { ...newNote(inRange(time, range, fps)), range }
}

export function adjustSegment(
  initial: Segment,
  action: RangeAction,
  delta: number,
  duration: number,
  fps: number
): Segment {
  const { startSeconds: start, endSeconds: end } = initial.range
  const offset = Math.round(delta * fps) / fps
  if (action === 'move') {
    const shift = clamp(offset, -start, duration - end)
    return {
      ...initial,
      time: initial.time + shift,
      range: { startSeconds: start + shift, endSeconds: end + shift }
    }
  }
  const range =
    action === 'start'
      ? { startSeconds: clamp(start + offset, 0, end - 1 / fps), endSeconds: end }
      : {
          startSeconds: start,
          endSeconds: Math.min(duration, Math.max(start + 1 / fps, end + offset))
        }
  return { ...initial, range, time: inRange(initial.time, range, fps) }
}

/** Reserve the hit area as well as the visible interval, so almost coincident notes remain clickable. */
export function placeNotes(notes: Note[], duration: number, width: number) {
  const ends: number[] = []
  const markers = notes.map((note) => ({
    note,
    row: 0,
    start: note.range?.startSeconds ?? note.time,
    end: note.range?.endSeconds ?? note.time
  }))
  // Sort only for layout. Reordering DOM nodes during a drag can lose pointer capture.
  // Match the precision of the displayed time so minor seek rounding won't swap lanes.
  const ordered = [...markers].sort((a, b) => Math.round(a.start * 100) - Math.round(b.start * 100))
  for (const marker of ordered) {
    const { start, end } = marker
    const x = (start / duration) * width
    const length = ((end - start) / duration) * width
    const pad = Math.max(0, (18 - length) / 2)
    let row = ends.findIndex((right) => right + 4 < x - pad)
    if (row < 0) row = ends.length
    ends[row] = x + length + pad
    marker.row = row
  }
  return { markers, rows: Math.max(1, ends.length) }
}

export type Size = { width: number; height: number }
export type Point = { x: number; y: number }
export function badgePoint(mark: Mark, { width, height }: Size): Point {
  let x = Math.max(mark.x1, mark.x2) * width
  let y = Math.min(mark.y1, mark.y2) * height
  if (mark.kind === 'arrow') {
    const angle = Math.atan2((mark.y2 - mark.y1) * height, (mark.x2 - mark.x1) * width)
    x = mark.x1 * width - Math.cos(angle) * 20
    y = mark.y1 * height - Math.sin(angle) * 20
  } else if (y >= 32) y -= 20
  else if (x + 32 <= width) x += 20
  else x -= 20
  return { x: clamp(x, 12, width - 12), y: clamp(y, 12, height - 12) }
}
