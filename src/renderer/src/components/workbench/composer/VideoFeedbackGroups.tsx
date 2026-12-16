import { useContext, useEffect, useState } from 'react'
import { Tooltip } from 'antd'
import { HiChevronUp, HiOutlineFilm, HiPhoto, HiXMark } from 'react-icons/hi2'
import type { VideoFeedbackNode } from '../../../../../shared/types'
import { groupVideoFeedback } from '../../../../../shared/videoFeedback'
import { t } from '../../../i18n'
import { clock } from '../../media/videoNotes'
import { VideoFeedbackContext } from './VideoFeedbackContext'

function Screenshot({ path, label }: { path: string; label: string }) {
  const feedback = useContext(VideoFeedbackContext)
  const [url, setUrl] = useState('')
  useEffect(() => {
    let active = true
    let objectUrl = ''
    void window.api
      .readFile(path)
      .then((bytes) => {
        if (!active) return
        objectUrl = URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: 'image/png' }))
        setUrl(objectUrl)
      })
      .catch(() => {}) // Keep the text and timestamp if the screenshot is unavailable.
    return () => {
      active = false
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [path])
  return (
    <button
      type="button"
      className="flex aspect-video w-[26%] max-w-[104px] shrink-0 cursor-zoom-in items-center justify-center overflow-hidden rounded-md bg-[var(--notion-surface-hover)] text-[var(--notion-text-faint)] disabled:cursor-default"
      disabled={!url}
      aria-label={label}
      onClick={() =>
        feedback?.previewImage({ name: path.split(/[/\\]/).pop() || 'video.png', src: url })
      }
    >
      {url ? (
        <img src={url} alt={label} className="h-full w-full object-contain" />
      ) : (
        <HiPhoto className="size-4" />
      )}
    </button>
  )
}

type Props = {
  nodes: VideoFeedbackNode[]
  draft?: boolean
  onToggle?: () => void
}

function VideoGroup({ nodes, draft = false, onToggle }: Props) {
  const feedback = useContext(VideoFeedbackContext)
  const [expanded, setExpanded] = useState(true)
  const { filePath } = nodes[0]
  const name = filePath.split(/[/\\]/).pop() || filePath
  const removeLabel = t(($) => $.editors.videoNotes.removeFeedback)
  return (
    <div data-role="video-feedback-group" className="min-w-0 text-[13px] leading-5">
      <button
        type="button"
        className="flex w-full items-center justify-between gap-2 rounded-md text-[var(--notion-text-soft)] hover:text-[var(--notion-text)]"
        aria-expanded={expanded}
        title={filePath}
        onClick={() => {
          setExpanded(!expanded)
          onToggle?.()
        }}
      >
        <span className="inline-flex min-w-0 items-center gap-1.5 rounded-md bg-[var(--notion-blue-bg)] px-[7px] py-[3px] text-[var(--notion-blue)]">
          <HiOutlineFilm className="size-4 shrink-0" />
          <span className="truncate">{name}</span>
        </span>
        <span className="flex shrink-0 items-center gap-1 pr-1 text-xs">
          {t(($) => $.editors.videoNotes.count, { count: nodes.length })}
          <HiChevronUp className={`size-3.5 ${expanded ? '' : 'rotate-180'}`} aria-hidden />
        </span>
      </button>
      {expanded &&
        nodes.map((node) => {
          const { range, timeSeconds } = node
          const time = range
            ? `${clock(range.startSeconds)} – ${clock(range.endSeconds)}`
            : clock(timeSeconds)
          return (
            <div
              key={node.id}
              data-role="video-feedback"
              data-feedback-id={node.id}
              className="group/opinion relative mt-2.5 flex items-start gap-[min(3%,12px)]"
            >
              <Screenshot
                key={node.screenshotPath}
                path={node.screenshotPath}
                label={`${name} · ${time}`}
              />
              <div className="min-w-0 flex-1 text-[var(--notion-text)] [overflow-wrap:anywhere]">
                <div className="flex items-start justify-between gap-1">
                  {draft && node.geometry ? (
                    <button
                      type="button"
                      data-role="video-feedback-time"
                      className="text-left text-xs leading-5 whitespace-normal text-[var(--notion-blue)] tabular-nums hover:underline"
                      title={t(($) => $.editors.videoNotes.viewFrame) + ' · ' + clock(timeSeconds)}
                      onClick={() => feedback?.navigate(node)}
                    >
                      {time}
                    </button>
                  ) : (
                    <span className="text-xs leading-5 text-[var(--notion-text-soft)] tabular-nums">
                      {time}
                    </span>
                  )}
                  {draft && (
                    <Tooltip title={removeLabel}>
                      <button
                        type="button"
                        aria-label={removeLabel}
                        disabled={feedback?.locked}
                        className="flex size-5 shrink-0 items-center justify-center rounded text-[var(--notion-text-soft)] opacity-0 group-hover/opinion:opacity-100 hover:bg-[var(--notion-surface-hover)] focus-visible:opacity-100"
                        onClick={() => feedback?.remove(node.id)}
                      >
                        <HiXMark className="size-4" />
                      </button>
                    </Tooltip>
                  )}
                </div>
                {node.frameText && <div className="whitespace-pre-wrap">{node.frameText}</div>}
                {node.annotations.map((item) => (
                  <div key={item.number} className="flex items-start gap-[5px]">
                    <span className="mt-[2.5px] flex h-[15px] min-w-[15px] shrink-0 items-center justify-center rounded-full bg-[var(--notion-accent-blue)] px-0.5 text-[10px] leading-none text-[var(--notion-accent-contrast)]">
                      {item.number}
                    </span>
                    <span className="min-w-0 whitespace-pre-wrap">{item.text}</span>
                  </div>
                ))}
              </div>
            </div>
          )
        })}
    </div>
  )
}

export default function VideoFeedbackGroups({ nodes, draft, onToggle }: Props) {
  return (
    <div className="grid min-w-0 grid-cols-1 gap-3.5">
      {groupVideoFeedback(nodes).map(({ key, notes }) => (
        <VideoGroup key={key} nodes={notes} draft={draft} onToggle={onToggle} />
      ))}
    </div>
  )
}
