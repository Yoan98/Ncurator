import { useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { Tooltip } from 'antd'
import type { VideoPreviewFrame } from '../../../../shared/preview'
import { snapVideoTime } from '../../../../shared/videoFeedback'
import { t } from '../../i18n'
import {
  adjustSegment,
  clamp,
  clock,
  placeNotes,
  type Note,
  type RangeAction,
  type Segment
} from './videoNotes'

type Props = {
  frames: VideoPreviewFrame[]
  duration: number
  fps: number
  time: number
  notes: Note[]
  segment: Segment | null
  locked: boolean
  onSeek: (time: number) => void
  onOpen: (note: Note) => void
  onAdjust: (segment: Segment, previewTime: number) => void
}

export default function VideoTimeline({
  frames,
  duration,
  fps,
  time,
  notes,
  segment,
  locked,
  onSeek,
  onOpen,
  onAdjust
}: Props) {
  const rail = useRef<HTMLDivElement>(null)
  const drag = useRef<{
    initial: Segment
    action: RangeAction
    x: number
    latest: Segment
  } | null>(null)
  const [width, setWidth] = useState(480)
  useLayoutEffect(() => {
    const element = rail.current!
    const measure = () => setWidth(element.clientWidth)
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    measure()
    return () => observer.disconnect()
  }, [])
  const percent = (value: number) => (value / duration) * 100 + '%'
  const { markers, rows } = placeNotes(notes, duration, width)
  const anchors = markers.flatMap(({ start, end }) => [start, end])
  const scrub = (event: PointerEvent) => {
    const bounds = rail.current!.getBoundingClientRect()
    const raw = clamp((event.clientX - bounds.left) / bounds.width, 0, 1) * duration
    onSeek(snapVideoTime(raw, anchors, duration, bounds.width, event.altKey))
  }
  const preview = (next: Segment, action: RangeAction) => {
    if (action === 'move') onAdjust(next, next.time)
    else onAdjust(next, action === 'start' ? next.range.startSeconds : next.range.endSeconds)
  }
  const adjust = (action: RangeAction) => ({
    onPointerDown(event: PointerEvent<HTMLButtonElement>) {
      if (!segment || event.button !== 0 || locked) return
      event.preventDefault()
      event.currentTarget.setPointerCapture(event.pointerId)
      drag.current = { initial: segment, latest: segment, x: event.clientX, action }
      onAdjust(segment, segment.time)
    },
    onPointerMove(event: PointerEvent<HTMLButtonElement>) {
      const move = drag.current
      if (!move || !event.currentTarget.hasPointerCapture(event.pointerId)) return
      const delta = ((event.clientX - move.x) * duration) / width
      const next = adjustSegment(move.initial, move.action, delta, duration, fps)
      move.latest = next
      preview(next, action)
    },
    onPointerCancel() {
      if (drag.current) drag.current.latest = drag.current.initial
    },
    onLostPointerCapture() {
      if (drag.current) onAdjust(drag.current.latest, drag.current.latest.time)
      drag.current = null
    },
    onKeyDown(event: React.KeyboardEvent<HTMLButtonElement>) {
      if (!segment || locked || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return
      event.preventDefault()
      event.stopPropagation()
      const delta = (event.key === 'ArrowRight' ? 1 : -1) / fps
      preview(adjustSegment(segment, action, delta, duration, fps), action)
    }
  })
  const range = segment?.range
  const tiny = range && ((range.endSeconds - range.startSeconds) * width) / duration < 24
  const divisions = Math.max(1, Math.min(6, Math.floor(width / 71), Math.floor(duration)))
  return (
    <div className="nc-video-timeline">
      <div ref={rail} className="nc-video-rail">
        <div
          className="nc-video-filmstrip"
          role="slider"
          tabIndex={0}
          aria-label={t(($) => $.editors.videoNotes.timeline)}
          aria-valuemin={0}
          aria-valuemax={duration}
          aria-valuenow={time}
          aria-valuetext={clock(time)}
          onPointerDown={(event) => {
            if (event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            scrub(event)
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) scrub(event)
          }}
          onKeyDown={(event) => {
            if (event.key === 'Home' || event.key === 'End') {
              event.preventDefault()
              onSeek(event.key === 'Home' ? 0 : duration)
            }
          }}
        >
          {frames.map((frame) => (
            <img key={frame.timeSeconds} src={frame.url} alt="" draggable={false} />
          ))}
        </div>
        {range && (
          <>
            <span
              className="nc-video-shade"
              style={{ left: 0, width: percent(range.startSeconds) }}
            />
            <span
              className="nc-video-shade"
              style={{ right: 0, width: percent(duration - range.endSeconds) }}
            />
            <div
              className="nc-video-span"
              data-tiny={!!tiny}
              style={{
                left: percent(range.startSeconds),
                right: percent(duration - range.endSeconds)
              }}
            >
              {(['start', 'end'] as const).map((edge) => {
                const label =
                  edge === 'start'
                    ? t(($) => $.editors.videoNotes.in)
                    : t(($) => $.editors.videoNotes.out)
                return (
                  <button
                    type="button"
                    className="nc-video-grip"
                    key={edge}
                    aria-label={label}
                    disabled={locked}
                    {...adjust(edge)}
                  />
                )
              })}
            </div>
          </>
        )}
        <span className="nc-video-playhead" style={{ left: percent(time) }} />
      </div>
      <div className="nc-video-markers" style={{ height: rows * 17 + 2 }}>
        {markers.map(({ note, row, start, end }) => {
          const selected = note.id === segment?.id
          const label = note.range ? clock(start) + ' – ' + clock(end) : clock(start)
          const preview = note.text || note.marks.find((mark) => mark.text)?.text
          const hint = selected
            ? t(($) => $.editors.videoNotes.move)
            : [label, preview?.slice(0, 35)].filter(Boolean).join('  ')
          const name = selected
            ? t(($) => $.editors.videoNotes.move)
            : note.range
              ? t(($) => $.editors.videoNotes.editRange)
              : t(($) => $.editors.videoNotes.viewFrame)
          return (
            <Tooltip key={note.id} title={hint} mouseEnterDelay={0.4}>
              <button
                type="button"
                className={note.range ? 'nc-video-band' : 'nc-video-dot'}
                aria-label={[name, label, preview?.slice(0, 35)].filter(Boolean).join(' ')}
                aria-current={selected}
                data-filled={!!preview}
                style={{
                  top: row * 17 + 1,
                  left: percent(start),
                  width: note.range ? percent(end - start) : undefined
                }}
                onClick={() => {
                  if (!selected) onOpen(note)
                }}
                {...(selected ? adjust('move') : {})}
              >
                <span />
              </button>
            </Tooltip>
          )
        })}
      </div>
      <div className="nc-video-ruler" aria-hidden>
        {Array.from({ length: divisions + 1 }, (_, i) => {
          const seconds = (i * duration) / divisions
          return (
            <span key={i} style={{ left: percent(seconds) }}>
              {clock(seconds, duration < 1)}
            </span>
          )
        })}
      </div>
    </div>
  )
}
