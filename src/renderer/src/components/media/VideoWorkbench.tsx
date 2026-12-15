import {
  useEffectEvent,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject
} from 'react'
import { createPortal } from 'react-dom'
import { App } from 'antd'
import type { VideoPreviewFrame, VideoPreviewSnapshot } from '../../../../shared/preview'
import { t } from '../../i18n'
import type { VideoFeedbackState } from '../workbench/composer/VideoFeedbackContext'
import PreviewModeSwitch from '../workbench/PreviewModeSwitch'
import { captureVideoNote } from './captureVideoNote'
import VideoAnnotations from './VideoAnnotations'
import VideoControls, { type VideoTool } from './VideoControls'
import VideoNoteEditor from './VideoNoteEditor'
import VideoTimeline from './VideoTimeline'
import {
  clamp,
  fromNode,
  inRange,
  newNote,
  startSegment,
  type Mark,
  type Note,
  type Segment
} from './videoNotes'
import './video-workbench.css'

type Props = {
  source: string
  snapshot: VideoPreviewSnapshot
  video: RefObject<HTMLVideoElement | null>
  actionsContainer?: HTMLElement | null
  feedback: VideoFeedbackState
  children: ReactNode
}

export default function VideoWorkbench({
  source,
  snapshot,
  video: videoRef,
  actionsContainer,
  feedback,
  children
}: Props) {
  const { message } = App.useApp()
  const stage = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 320, height: 180 })
  const [editing, setEditing] = useState(false)
  const [frames, setFrames] = useState<VideoPreviewFrame[] | null>(null)
  const [time, setTime] = useState(0)
  const [paused, setPaused] = useState(true)
  const [rate, setRate] = useState(1)
  const [duration, setDuration] = useState(snapshot.duration || 0)
  const [aspect, setAspect] = useState((snapshot.width || 16) / (snapshot.height || 9))
  const fps = snapshot.fps || 30
  const [tool, setTool] = useState<Mark['kind'] | null>(null)
  const [editor, setEditor] = useState<number | 'text' | null>(null)
  const [segment, setSegment] = useState<Segment | null>(null)
  const [drafts, setDrafts] = useState<Note[]>([])
  const [version, setVersion] = useState(snapshot.version)
  const [saving, setSaving] = useState(false)
  const pending = useRef<Promise<void> | null>(null)
  const mounted = useRef(false)
  const locked = feedback.locked || saving
  const navigation = feedback.navigation
  const filePath =
    snapshot.originalPath ||
    (navigation?.node.versionPath === source ? navigation.node.filePath : source)

  // Composer owns saved notes. Only uncommitted edits override them locally.
  const saved = feedback.nodes
    .filter(
      (node) =>
        node.versionPath === source || (node.filePath === filePath && node.version === version)
    )
    .map(fromNode)
  const byId = new Map(saved.map((note) => [note.id, note]))
  for (const draft of drafts) byId.set(draft.id, draft)
  if (segment) byId.set(segment.id, segment)
  const notes = [...byId.values()]
  const current =
    segment || notes.find((note) => !note.range && Math.abs(note.time - time) < 0.5 / fps)
  const original = saved.find((note) => note.id === current?.id)
  const selected = current?.marks.find((mark) => mark.number === editor)

  useEffect(() => {
    if (!editing || frames) return
    void window.api
      .previewVideoFrames(snapshot.id)
      .then(setFrames)
      .catch(() => {})
  }, [editing, frames, snapshot.id])

  useLayoutEffect(() => {
    if (!editing) return
    const el = stage.current!
    const measure = () => setSize({ width: el.clientWidth, height: el.clientHeight })
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    measure()
    return () => observer.disconnect()
  }, [editing])

  useEffect(() => {
    const player = videoRef.current!
    const metadata = () => {
      if (player.videoHeight) setAspect(player.videoWidth / player.videoHeight)
      if (Number.isFinite(player.duration)) setDuration(player.duration)
    }
    const sync = () => {
      setTime(player.currentTime)
      setPaused(player.paused)
      setRate(player.playbackRate)
    }
    metadata()
    sync()
    player.addEventListener('loadedmetadata', metadata)
    player.addEventListener('ratechange', sync)
    player.addEventListener('pause', sync)
    player.addEventListener('play', sync)
    mounted.current = true
    return () => {
      mounted.current = false
      player.removeEventListener('loadedmetadata', metadata)
      player.removeEventListener('ratechange', sync)
      player.removeEventListener('pause', sync)
      player.removeEventListener('play', sync)
      player.pause()
    }
  }, [snapshot.id, videoRef])

  const end = segment?.range.endSeconds
  useEffect(() => {
    if (!editing || paused) return
    const player = videoRef.current!
    let handle = 0
    const tick = () => {
      if (player.paused) return
      if (end !== undefined && player.currentTime >= end) {
        player.pause()
        player.currentTime = end
      }
      setTime(player.currentTime)
      if (!player.paused) handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [editing, paused, end, videoRef])

  const position = (seconds: number) => {
    const player = videoRef.current!
    player.pause()
    const target = clamp(seconds, 0, duration)
    player.currentTime = target
    setTime(target)
  }
  const seek = (seconds: number) => {
    if (saving) return
    position(seconds)
    setEditor(segment ? 'text' : null)
  }
  const step = (direction: number) => seek(time + direction / fps)
  const play = () => {
    const player = videoRef.current!
    if (!player.paused) {
      player.pause()
      return
    }
    if (segment && (time < segment.range.startSeconds || time >= segment.range.endSeconds)) {
      position(segment.range.startSeconds)
    } else if (time >= duration) position(0)
    setEditor(segment ? 'text' : null)
    setTool(null)
    void player.play().catch(() => {})
  }
  const open = (note: Note) => {
    if (saving) return
    position(note.time)
    setSegment(note.range ? { ...note, range: note.range } : null)
    const mark = note.range || note.text ? undefined : note.marks[0]
    setTool(mark?.kind ?? null)
    setEditor(mark?.number ?? 'text')
  }
  const restore = useEffectEvent(() => {
    const node = navigation?.node
    if (!node || (node.versionPath || node.filePath) !== source) return
    const note = fromNode(node)
    // A historical message can be used as a starting point without editing the sent token.
    if (!feedback.nodes.some((item) => item.id === node.id) && !note.range) {
      setDrafts((items) => [...items.filter((item) => item.id !== note.id), note])
    }
    setEditing(true)
    open(note)
  })
  useEffect(() => {
    restore()
  }, [navigation, source])

  const replacePoint = (note: Note, saved = original) => {
    // A folded editor can have unsaved text alongside other saved opinions on this frame.
    const changed =
      note.text !== (saved?.text ?? '') ||
      note.marks.length !== (saved?.marks.length ?? 0) ||
      note.marks.some(
        (mark) =>
          !saved?.marks.some(
            (item) =>
              item.number === mark.number &&
              item.text === mark.text &&
              item.x1 === mark.x1 &&
              item.x2 === mark.x2 &&
              item.y1 === mark.y1 &&
              item.y2 === mark.y2
          )
      )
    setDrafts((items) => {
      const rest = items.filter((item) => item.id !== note.id)
      return changed ? [...rest, note] : rest
    })
  }
  const change = (note: Note) => {
    if (note.range) setSegment({ ...note, range: note.range })
    else replacePoint(note)
  }
  const close = () => {
    setEditor(null)
    setTool(null)
    setSegment(null)
  }
  useImperativeHandle(feedback.editor, () => ({
    pending: () => pending.current,
    openDraft(id) {
      const note = byId.get(id)
      if (!note || !saved.some((item) => item.id === id)) return false
      setEditing(true)
      open(note)
      return true
    },
    discard(id) {
      setDrafts((items) => items.filter((item) => item.id !== id))
      if (current?.id === id) close()
    }
  }))
  const cancel = () => {
    videoRef.current?.pause()
    if (selected) {
      setEditor(segment ? 'text' : null)
      return
    }
    if (current && !segment) {
      replacePoint({ ...current, text: original?.text ?? '' })
    }
    close()
  }
  const choose = (next: VideoTool) => {
    const player = videoRef.current!
    player.pause()
    const at = player.currentTime
    setTime(at)
    if (next === 'range') {
      if (segment) close()
      else open(startSegment(at, duration, fps))
    } else if (next === 'text') {
      setTool(null)
      setEditor(!segment && editor === 'text' ? null : 'text')
    } else {
      setTool(tool === next ? null : next)
      setEditor(segment ? 'text' : null)
    }
  }

  // Capture once at save time. Sending only has to await an in-flight write.
  const persist = (note: Note, afterSave: () => void) => {
    if (locked || pending.current) return
    const hasText = note.text.trim() || note.marks.some((mark) => mark.text.trim())
    if (!hasText) {
      if (original) feedback.remove(note.id)
      afterSave()
      return
    }
    const player = videoRef.current!
    const target = note.range ? inRange(note.time, note.range, fps) : note.time
    setSaving(true)
    setTime(target)
    const write = captureVideoNote(
      player,
      size,
      { ...note, time: target },
      snapshot,
      feedback.partnerId,
      filePath
    )
      .then((node) => {
        if (!mounted.current) return
        setVersion(node.version)
        feedback.save(node)
        afterSave()
      })
      .finally(() => {
        pending.current = null
        if (mounted.current) setSaving(false)
      })
    pending.current = write
    void write.catch((error) =>
      message.error(error instanceof Error ? error.message : t(($) => $.common.couldNotSave))
    )
  }
  const save = () => {
    if (!current) return
    if (segment) {
      persist({ ...segment, time }, close)
      return
    }
    const marks = original?.marks ?? []
    const note = {
      ...current,
      text: selected ? (original?.text ?? '') : current.text,
      marks: selected
        ? [...marks.filter((item) => item.number !== selected.number), selected].sort(
            (a, b) => a.number - b.number
          )
        : marks
    }
    persist(note, () => {
      replacePoint(current, note)
      close()
    })
  }
  const remove = () => {
    if (!current) return
    if (!selected && segment) {
      if (original) feedback.remove(segment.id)
      close()
      return
    }
    const without = (note: Note) =>
      selected
        ? { ...note, marks: note.marks.filter((item) => item.number !== selected.number) }
        : { ...note, text: '' }
    if (segment) {
      change(without(segment))
      setEditor('text')
      setTool(null)
      return
    }
    const updated = original && without(original)
    const finish = () => {
      replacePoint(without(current), updated)
      close()
    }
    if (updated && (!selected || original?.marks.some((mark) => mark.number === selected.number)))
      persist(updated, finish)
    else finish()
  }
  const modifyMark = (mark: Mark) => {
    const note = current || newNote(time)
    const exists = note.marks.some((item) => item.number === mark.number)
    const marks = exists
      ? note.marks.map((item) => (item.number === mark.number ? mark : item))
      : [...note.marks, mark]
    const next = note.range
      ? { ...note, marks, time: inRange(time, note.range, fps) }
      : { ...note, marks }
    if (next.range && next.time !== time) position(next.time)
    change(next)
    setTool(mark.kind)
    setEditor(mark.number)
    if (original && !segment && original.marks.some((item) => item.number === mark.number)) {
      // Dragging a saved shape updates its screenshot without committing open text edits.
      const moved = {
        ...original,
        marks: original.marks.map((item) =>
          item.number === mark.number ? { ...mark, text: item.text } : item
        )
      }
      persist(moved, () => replacePoint(next, moved))
    }
  }
  const note: Note = current || { id: '', time, text: '', marks: [] }
  const noteEditor =
    (selected || editor === 'text' || segment) && (paused || segment) ? (
      <VideoNoteEditor
        key={selected?.number ?? 'text'}
        note={note}
        mark={selected}
        size={size}
        locked={locked}
        saved={original}
        onClose={cancel}
        onSave={save}
        onDelete={remove}
        onSeek={seek}
        onEdit={(text) =>
          change(
            selected
              ? {
                  ...note,
                  marks: note.marks.map((mark) =>
                    mark.number === selected.number ? { ...mark, text } : mark
                  )
                }
              : { ...(current || newNote(time)), text }
          )
        }
      />
    ) : null
  const modes = (
    <PreviewModeSwitch
      mode="edit"
      active={editing}
      disabled={!duration || saving}
      onSwitch={() => {
        videoRef.current!.pause()
        setTime(videoRef.current!.currentTime)
        setEditing(!editing)
      }}
    />
  )
  return (
    <div
      className={editing ? 'nc-video-workbench' : 'nc-video-preview'}
      data-testid={editing ? 'video-workbench' : 'workbench-video-preview'}
      onKeyDown={(event) => {
        if (!editing || event.defaultPrevented || event.nativeEvent.isComposing || saving) return
        if (event.key === 'Escape') {
          cancel()
          return
        }
        if (
          event.target instanceof HTMLTextAreaElement ||
          event.target instanceof HTMLSelectElement
        )
          return
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          step(event.key === 'ArrowLeft' ? -1 : 1)
        }
      }}
    >
      {actionsContainer ? (
        createPortal(modes, actionsContainer)
      ) : (
        <div className="nc-video-mode-fallback">{modes}</div>
      )}
      <div className={editing ? 'nc-video-stage-holder' : 'nc-video-canvas'}>
        <div
          ref={stage}
          className={editing ? 'nc-video-stage' : 'nc-video-stage-preview'}
          style={{ aspectRatio: aspect, width: `min(100%, ${100 * aspect}cqh)` }}
        >
          <div inert={editing} className="nc-video-media">
            {children}
          </div>
          {editing && paused && (
            <VideoAnnotations
              size={size}
              marks={note.marks}
              tool={tool}
              selected={selected?.number}
              locked={locked}
              onChange={modifyMark}
              onSelect={(mark) => {
                setEditor(
                  mark && selected?.number !== mark.number ? mark.number : segment ? 'text' : null
                )
                if (mark) setTool(mark.kind)
              }}
            />
          )}
          {editing && !paused && (
            <button
              className="nc-video-pause-surface"
              type="button"
              aria-hidden
              tabIndex={-1}
              onClick={play}
            />
          )}
          {editing && selected && noteEditor}
        </div>
      </div>
      {editing && duration > 0 && (
        <div className="nc-video-desk" inert={saving}>
          <VideoControls
            time={time}
            duration={duration}
            paused={paused}
            rate={rate}
            locked={locked}
            tool={!segment && editor === 'text' ? 'text' : tool}
            hasText={!!current?.text.trim()}
            ranging={!!segment}
            onTool={choose}
            onPlay={play}
            onStep={step}
            onRate={(value) => {
              videoRef.current!.playbackRate = value
            }}
          />
          <VideoTimeline
            frames={frames ?? []}
            duration={duration}
            time={time}
            fps={fps}
            locked={locked}
            notes={notes}
            segment={segment}
            onSeek={seek}
            onOpen={open}
            onAdjust={(next, preview) => {
              setSegment(next)
              position(preview)
              setEditor('text')
              setTool(null)
            }}
          />
          {!selected && noteEditor}
        </div>
      )}
    </div>
  )
}
