import { useCallback, useEffect, useRef, useState, useContext } from 'react'
import { createPortal } from 'react-dom'
import { App, Spin, Tooltip } from 'antd'
import {
  HiArrowTopRightOnSquare,
  HiOutlineExclamationCircle,
  HiOutlineArrowPath
} from 'react-icons/hi2'
import { VideoPlayer, NeutralVideoSkin, Video } from '@videojs/react/video'
import { I18nProvider } from '@videojs/react/i18n'
import '@videojs/react/i18n/locales/zh-CN/register'
import '@videojs/react/video/neutral-skin.css'
import { t, getRendererRuntime } from '../../i18n'
import type { VideoPreviewSnapshot } from '../../../../shared/preview'
import { VideoFeedbackContext } from '../workbench/composer/VideoFeedbackContext'
import PreviewModeSwitch from '../workbench/PreviewModeSwitch'
import './preview.css'
import VideoWorkbench from './VideoWorkbench'
import VideoDownscale from './VideoDownscale'
import { VIDEO_RATES } from './videoNotes'

type Props = {
  source: string
  name?: string
  inline?: boolean
  unavailable?: boolean
  actionsContainer?: HTMLElement | null
}

export default function VideoPreview({
  source,
  name,
  inline = false,
  unavailable = false,
  actionsContainer
}: Props) {
  const { message } = App.useApp()
  const feedback = useContext(VideoFeedbackContext)
  const [snapshot, setSnapshot] = useState<VideoPreviewSnapshot | null>(null)
  const [failed, setFailed] = useState<'missing' | 'playback' | null>(null)
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)
  const videoRef = useRef<HTMLVideoElement>(null)
  const generationRef = useRef(0)
  const attemptsRef = useRef(0)
  const convertingRef = useRef(false)
  const playbackRequestedRef = useRef(false)

  const convert = useCallback(
    async (current: VideoPreviewSnapshot, generation: number): Promise<void> => {
      if (convertingRef.current) return
      convertingRef.current = true
      attemptsRef.current += 1
      setLoading(true)
      try {
        const next = await window.api.previewVideoConvert({
          id: current.id,
          forceTranscode: attemptsRef.current > 1 || current.converted
        })
        if (generationRef.current === generation) setSnapshot(next)
      } catch {
        if (generationRef.current === generation) setFailed('playback')
      } finally {
        if (generationRef.current === generation) convertingRef.current = false
      }
    },
    []
  )

  useEffect(() => {
    const generation = ++generationRef.current
    let resourceId: string | undefined
    let cancelled = false
    attemptsRef.current = 0
    convertingRef.current = false
    playbackRequestedRef.current = false
    setSnapshot(null)
    setFailed(unavailable ? 'missing' : null)
    setLoading(true)
    if (!unavailable) {
      void (async () => {
        if (!/^https:\/\//iu.test(source) && !(await window.api.fileExists(source))) {
          if (!cancelled) setFailed('missing')
          return
        }
        const opened = await window.api.previewVideoOpen({ source })
        resourceId = opened.id
        if (cancelled) {
          await window.api.previewResourceRelease(opened.id)
          return
        }
        setSnapshot(opened)
        const type = opened.codecs
          ? `${opened.mimeType}; codecs="${opened.codecs}"`
          : opened.mimeType
        if (!opened.converted && !document.createElement('video').canPlayType(type)) {
          await convert(opened, generation)
        }
      })().catch(() => {
        if (!cancelled) setFailed('playback')
      })
    }
    return () => {
      cancelled = true
      if (generationRef.current === generation) generationRef.current += 1
      if (resourceId) void window.api.previewResourceRelease(resourceId).catch(() => {})
    }
  }, [convert, retry, source, unavailable])

  useEffect(() => {
    if (snapshot?.status !== 'converting') return
    let cancelled = false
    let fetching = false
    const id = snapshot.id
    const timer = window.setInterval(() => {
      if (fetching) return
      fetching = true
      void window.api
        .previewVideoGet(id)
        .then((next) => {
          if (cancelled) return
          if (next.status === 'failed') setFailed('playback')
          setSnapshot(next)
        })
        .catch(() => {
          if (!cancelled) setFailed('playback')
        })
        .finally(() => {
          fetching = false
        })
    }, 400)
    return () => {
      cancelled = true
      window.clearInterval(timer)
    }
  }, [snapshot?.id, snapshot?.status])

  useEffect(() => {
    const video = videoRef.current
    return () => {
      video?.pause()
    }
  }, [snapshot?.url])

  const openSystem = async (): Promise<void> => {
    const result = /^https:\/\//iu.test(source)
      ? await window.api.openExternal(source)
      : await window.api.openPath(source)
    if (!result.success) void message.error(result.error || t(($) => $.workbench.couldNotOpen))
  }
  const converting = snapshot?.status === 'converting'
  const ready = snapshot?.status === 'ready'
  const local = !/^https:\/\//iu.test(source)
  const frame = (
    <div
      className="nc-video-frame"
      data-video-state={failed || (converting ? 'converting' : loading ? 'loading' : 'ready')}
    >
      {ready && !failed ? (
        <I18nProvider locale={getRendererRuntime().locale}>
          <VideoPlayer defaultPlaybackRates={VIDEO_RATES}>
            <NeutralVideoSkin className="nc-video-skin">
              <Video
                ref={videoRef}
                src={snapshot.url}
                crossOrigin={local ? 'anonymous' : undefined}
                playsInline
                preload="metadata"
                aria-label={name || t(($) => $.editors.videoPreview)}
                onPlay={() => {
                  playbackRequestedRef.current = true
                }}
                onLoadedData={() => {
                  setLoading(false)
                  if (playbackRequestedRef.current) void videoRef.current?.play().catch(() => {})
                }}
                onError={() => {
                  if (attemptsRef.current < 2) void convert(snapshot, generationRef.current)
                  else setFailed('playback')
                }}
              />
              <VideoDownscale key={snapshot.url} video={videoRef} />
            </NeutralVideoSkin>
          </VideoPlayer>
        </I18nProvider>
      ) : null}
      {loading || converting || failed ? (
        <div className="nc-video-overlay" role="status" aria-live="polite">
          {failed ? (
            <>
              <HiOutlineExclamationCircle className="h-6 w-6" aria-hidden />
              <strong>
                {failed === 'missing'
                  ? t(($) => $.editors.videoUnavailable)
                  : t(($) => $.editors.videoCannotPlay)}
              </strong>
              <span>
                {failed === 'missing'
                  ? t(($) => $.editors.videoMayHaveMoved)
                  : t(($) => $.editors.videoRetryOrOpen)}
              </span>
              {failed === 'playback' ? (
                <div className="nc-video-error-actions">
                  <button type="button" onClick={() => setRetry((value) => value + 1)}>
                    <HiOutlineArrowPath className="h-3.5 w-3.5" />
                    {t(($) => $.common.retry)}
                  </button>
                  <button type="button" onClick={() => void openSystem()}>
                    {t(($) => $.editors.openVideoWithSystem)}
                    <HiArrowTopRightOnSquare className="h-3.5 w-3.5" />
                  </button>
                </div>
              ) : null}
            </>
          ) : (
            <>
              <Spin size="small" />
              <span>
                {converting ? t(($) => $.editors.preparingVideo) : t(($) => $.editors.loadingVideo)}
              </span>
              {converting && typeof snapshot.progress === 'number' ? (
                <progress
                  max={100}
                  value={snapshot.progress}
                  aria-label={t(($) => $.editors.preparingVideo)}
                />
              ) : null}
              {converting && typeof snapshot.progress === 'number' ? (
                <span>{Math.floor(snapshot.progress)}%</span>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  )
  if (!inline && local && feedback && ready && !failed) {
    return (
      <VideoWorkbench
        key={snapshot.id}
        source={source}
        snapshot={snapshot}
        video={videoRef}
        actionsContainer={actionsContainer}
        feedback={feedback}
      >
        {frame}
      </VideoWorkbench>
    )
  }
  return (
    <div
      className={inline ? 'nc-video-inline' : 'nc-video-canvas'}
      data-testid="workbench-video-preview"
    >
      {!inline &&
        !local &&
        actionsContainer &&
        ready &&
        !failed &&
        createPortal(
          <Tooltip title={t(($) => $.editors.videoNotes.localOnly)}>
            <div>
              <PreviewModeSwitch mode="edit" active={false} />
            </div>
          </Tooltip>,
          actionsContainer
        )}
      {frame}
    </div>
  )
}
