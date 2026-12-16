import { useRef, useState, type PointerEvent } from 'react'
import { t } from '../../i18n'
import { badgePoint, clamp, type Mark, type Size, type Point } from './videoNotes'

type Handle = 'new' | 'move' | 'start' | 'end' | 'nw' | 'n' | 'ne' | 'e' | 'se' | 's' | 'sw' | 'w'
type Gesture = {
  action: Handle
  origin: Point
  mark: Mark
}

function draggedMark({ action, origin, mark }: Gesture, point: Point): Mark {
  const { x, y } = point
  const left = Math.min(mark.x1, mark.x2),
    right = Math.max(mark.x1, mark.x2)
  const top = Math.min(mark.y1, mark.y2),
    bottom = Math.max(mark.y1, mark.y2)
  if (action === 'move') {
    const dx = clamp(x - origin.x, -left, 1 - right),
      dy = clamp(y - origin.y, -top, 1 - bottom)
    return { ...mark, x1: mark.x1 + dx, y1: mark.y1 + dy, x2: mark.x2 + dx, y2: mark.y2 + dy }
  }
  if (action === 'start') return { ...mark, x1: x, y1: y }
  if (action === 'new' || action === 'end') return { ...mark, x2: x, y2: y }
  return {
    ...mark,
    x1: action.includes('w') ? x : left,
    x2: action.includes('e') ? x : right,
    y1: action.includes('n') ? y : top,
    y2: action.includes('s') ? y : bottom
  }
}

type Controls = {
  selected?: number
  begin: (event: PointerEvent, mark: Mark, handle?: Handle) => void
  toggle: (mark: Mark) => void
}

// The same artwork is rendered without controls into the image sent to the model.
export function MarkArtwork({
  marks,
  size,
  controls
}: {
  marks: Mark[]
  size: Size
  controls?: Controls
}) {
  const { width, height } = size
  return (
    <>
      {marks.map((mark) => {
        const x1 = mark.x1 * width,
          x2 = mark.x2 * width,
          y1 = mark.y1 * height,
          y2 = mark.y2 * height
        const left = Math.min(x1, x2),
          top = Math.min(y1, y2),
          right = Math.max(x1, x2),
          bottom = Math.max(y1, y2)
        const box = mark.kind === 'rectangle'
        const filled = !!mark.text.trim()
        const handles: [Handle, number, number][] = box
          ? [
              ['nw', left, top],
              ['ne', right, top],
              ['sw', left, bottom],
              ['se', right, bottom],
              ['n', (left + right) / 2, top],
              ['s', (left + right) / 2, bottom],
              ['w', left, (top + bottom) / 2],
              ['e', right, (top + bottom) / 2]
            ]
          : [
              ['start', x1, y1],
              ['end', x2, y2]
            ]
        const angle = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI
        return (
          <g
            key={mark.number}
            className={filled ? 'has-opinion' : 'empty-opinion'}
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinejoin="round"
          >
            <g onPointerDown={(event) => controls?.begin(event, mark)} style={{ cursor: 'move' }}>
              {box ? (
                <>
                  <rect
                    x={left}
                    y={top}
                    width={right - left}
                    height={bottom - top}
                    stroke="white"
                    strokeWidth={4}
                    strokeOpacity={0.8}
                    strokeDasharray={filled ? undefined : '6 4'}
                  />
                  <rect
                    x={left}
                    y={top}
                    width={right - left}
                    height={bottom - top}
                    fill="transparent"
                    strokeDasharray={filled ? undefined : '6 4'}
                  />
                </>
              ) : (
                <>
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    strokeWidth={2.6}
                    strokeDasharray={filled ? undefined : '6 4'}
                  />
                  <path
                    d="M-9 -8L0 0L-9 8"
                    transform={`translate(${x2} ${y2}) rotate(${angle})`}
                    strokeWidth={2.6}
                    strokeLinecap="round"
                  />
                  {controls && (
                    <line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth={15} />
                  )}
                </>
              )}
            </g>
            {controls?.selected === mark.number &&
              handles.map(([handle, x, y]) => (
                <g
                  key={handle}
                  className={'nc-video-handle ' + handle}
                  transform={`translate(${x} ${y})`}
                  onPointerDown={(event) => controls.begin(event, mark, handle)}
                >
                  <rect x={-7} y={-7} width={14} height={14} stroke="none" fill="transparent" />
                  <rect
                    x={-3.5}
                    y={-3.5}
                    width={7}
                    height={7}
                    rx={box ? 1.5 : 4}
                    fill="white"
                    strokeWidth={1}
                  />
                </g>
              ))}
          </g>
        )
      })}
      {marks.map((mark) => {
        const { x, y } = badgePoint(mark, size)
        const filled = !!mark.text.trim()
        return (
          <g
            key={mark.number}
            className="nc-video-number"
            role={controls ? 'button' : undefined}
            tabIndex={controls ? 0 : undefined}
            aria-label={
              controls ? t(($) => $.editors.videoNotes.mark, { number: mark.number }) : undefined
            }
            aria-expanded={controls?.selected === mark.number}
            onPointerDown={(event) => event.stopPropagation()}
            onClick={() => controls?.toggle(mark)}
            onKeyDown={(event) => {
              if (event.key === ' ' || event.key === 'Enter') {
                event.preventDefault()
                controls?.toggle(mark)
              }
            }}
          >
            {controls && (
              <circle
                className="nc-video-number-focus"
                cx={x}
                cy={y}
                r={13.5}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
              />
            )}
            <circle
              cx={x}
              cy={y}
              r={10.5}
              stroke={filled ? 'white' : 'currentColor'}
              strokeWidth={1.5}
              fill={filled ? 'currentColor' : 'white'}
            />
            <text
              x={x}
              y={y}
              fontSize={12}
              fontFamily="sans-serif"
              fontWeight="500"
              textAnchor="middle"
              dominantBaseline="central"
              fill={filled ? 'white' : 'currentColor'}
            >
              {mark.number}
            </text>
          </g>
        )
      })}
    </>
  )
}

type Props = {
  size: Size
  marks: Mark[]
  tool: Mark['kind'] | null
  selected?: number
  locked: boolean
  onChange: (mark: Mark) => void
  onSelect: (mark?: Mark) => void
}

export default function VideoAnnotations({
  size,
  marks,
  tool,
  selected,
  locked,
  onChange,
  onSelect
}: Props) {
  const svg = useRef<SVGSVGElement>(null)
  const gesture = useRef<Gesture | null>(null)
  const [moving, setMoving] = useState<Mark | null>(null)
  const point = (event: PointerEvent) => {
    const rect = svg.current!.getBoundingClientRect()
    return {
      x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
      y: clamp((event.clientY - rect.top) / rect.height, 0, 1)
    }
  }
  const begin = (event: PointerEvent, mark?: Mark, action: Handle = 'move') => {
    if (locked || event.button !== 0) return
    event.stopPropagation()
    event.preventDefault()
    const origin = point(event)
    if (!mark) {
      if (!tool) {
        onSelect()
        return
      }
      action = 'new'
      mark = {
        number: 1 + Math.max(0, ...marks.map((item) => item.number)),
        kind: tool,
        text: '',
        x1: origin.x,
        y1: origin.y,
        x2: origin.x,
        y2: origin.y
      }
    }
    gesture.current = { action, mark, origin }
    svg.current!.setPointerCapture(event.pointerId)
  }
  const end = (event: PointerEvent) => {
    const drag = gesture.current
    if (!drag) return
    gesture.current = null
    setMoving(null)
    const next = draggedMark(drag, point(event))
    const w = Math.abs(next.x1 - next.x2) * size.width
    const h = Math.abs(next.y1 - next.y2) * size.height
    if (next.kind === 'rectangle' ? w < 5 || h < 5 : Math.hypot(w, h) < 6) return
    if (!moving && drag.action !== 'new') onSelect(drag.mark)
    else onChange(next)
  }
  const display = moving
    ? [...marks.filter((mark) => mark.number !== moving.number), moving]
    : marks
  return (
    <svg
      ref={svg}
      className="nc-video-marks"
      aria-label={t(($) => $.editors.videoNotes.marks)}
      data-drawing={!!tool}
      data-moving={!!moving}
      onPointerDown={(event) => begin(event)}
      onPointerMove={(event) => {
        if (gesture.current && event.currentTarget.hasPointerCapture(event.pointerId)) {
          setMoving(draggedMark(gesture.current, point(event)))
        }
      }}
      onPointerUp={end}
      onLostPointerCapture={() => {
        gesture.current = null
        setMoving(null)
      }}
    >
      <MarkArtwork
        marks={display}
        size={size}
        controls={{ selected: moving?.number ?? selected, begin, toggle: onSelect }}
      />
    </svg>
  )
}
