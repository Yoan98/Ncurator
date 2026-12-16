import { useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Tooltip } from 'antd'
import { HiOutlineTrash, HiOutlineXMark } from 'react-icons/hi2'
import { LuArrowDownToLine, LuArrowUpToLine, LuBrackets } from 'react-icons/lu'
import { t } from '../../i18n'
import { badgePoint, type Size, clamp, clock, type Mark, type Note } from './videoNotes'

type Props = {
  note: Note
  mark?: Mark
  size: Size
  saved?: Note
  locked: boolean
  onEdit: (value: string) => void
  onSave: () => void
  onClose: () => void
  onDelete: () => void
  onSeek: (seconds: number) => void
}

export default function VideoNoteEditor({
  note,
  mark,
  size,
  saved,
  locked,
  onEdit,
  onSave,
  onClose,
  onDelete,
  onSeek
}: Props) {
  const popover = useRef<HTMLDivElement>(null)
  const [above, setAbove] = useState(false)
  const moveLabel = above
    ? t(($) => $.editors.videoNotes.moveDown)
    : t(($) => $.editors.videoNotes.moveUp)
  const { range } = note
  const value = mark ? mark.text : note.text
  const canSave =
    !!value.trim() || (!mark && !!range && note.marks.some((item) => item.text.trim()))
  const canDelete = !!mark || !!(range ? saved : saved?.text)
  const removeLabel =
    range && !mark
      ? t(($) => $.editors.videoNotes.removeRange)
      : t(($) => $.editors.videoNotes.remove)
  useLayoutEffect(() => {
    const el = popover.current
    if (!mark || !el) return
    const place = () => {
      const { x, y } = badgePoint(mark, size)
      const w = el.offsetWidth,
        h = el.offsetHeight
      const roomRight = x + w + 21 <= size.width
      const roomLeft = x - w - 21 >= 0
      const left = roomRight ? x + 17 : x - w - 17
      const top = roomRight || roomLeft ? y - 12 : y + 20 + h < size.height ? y + 20 : y - h - 20
      el.style.left = clamp(left, 4, size.width - w - 4) + 'px'
      el.style.top = clamp(top, 4, size.height - h - 4) + 'px'
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(el)
    return () => observer.disconnect()
  }, [mark, size])
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      if (canSave && !locked) onSave()
    }
  }
  const input = (
    <textarea
      rows={1}
      autoFocus
      aria-label={
        mark
          ? t(($) => $.editors.videoNotes.markText, { number: mark.number })
          : range
            ? t(($) => $.editors.videoNotes.rangeText)
            : t(($) => $.editors.videoNotes.frameText)
      }
      placeholder={
        mark
          ? t(($) => $.editors.videoNotes.markPrompt)
          : range
            ? t(($) => $.editors.videoNotes.rangePrompt)
            : t(($) => $.editors.videoNotes.framePrompt)
      }
      value={value}
      disabled={locked}
      onChange={(event) => onEdit(event.target.value)}
      onKeyDown={onKeyDown}
    />
  )
  const actions = (
    <div className="nc-video-opinion-actions">
      {canDelete && (
        <Tooltip title={removeLabel}>
          <button
            type="button"
            className="nc-video-remove"
            aria-label={removeLabel}
            onClick={onDelete}
            disabled={locked}
          >
            <HiOutlineTrash />
          </button>
        </Tooltip>
      )}
      {!mark && (
        <button type="button" onClick={onClose} disabled={locked}>
          {t(($) => $.common.cancel)}
        </button>
      )}
      <button
        type="button"
        className="nc-video-save"
        disabled={locked || !canSave}
        onClick={onSave}
      >
        {t(($) => $.common.save)}
      </button>
    </div>
  )
  if (mark)
    return (
      <div className="nc-video-opinion-popover" ref={popover}>
        <div className="nc-video-opinion-heading">
          <span>{clock(note.time)}</span>
          <button type="button" aria-label={t(($) => $.common.close)} onClick={onClose}>
            <HiOutlineXMark />
          </button>
        </div>
        {input}
        {actions}
      </div>
    )
  return (
    <div className="nc-video-opinion-popover nc-video-text-opinion" data-above={above}>
      <div className="nc-video-opinion-heading">
        {range ? (
          <>
            <LuBrackets />
            <button
              type="button"
              aria-label={t(($) => $.editors.videoNotes.in)}
              onClick={() => onSeek(range.startSeconds)}
            >
              {clock(range.startSeconds)}
            </button>
            <span>–</span>
            <button
              type="button"
              aria-label={t(($) => $.editors.videoNotes.out)}
              onClick={() => onSeek(range.endSeconds)}
            >
              {clock(range.endSeconds)}
            </button>
            <span className="nc-video-length">
              {t(($) => $.editors.videoNotes.seconds, {
                duration: (range.endSeconds - range.startSeconds).toFixed(2)
              })}
            </span>
          </>
        ) : (
          <span>
            {t(($) => $.editors.videoNotes.frame)} · {clock(note.time)}
          </span>
        )}
        <Tooltip title={moveLabel}>
          <button
            type="button"
            className="nc-video-swap"
            aria-label={moveLabel}
            onClick={() => setAbove(!above)}
          >
            {above ? <LuArrowDownToLine /> : <LuArrowUpToLine />}
          </button>
        </Tooltip>
      </div>
      {input}
      {actions}
    </div>
  )
}
