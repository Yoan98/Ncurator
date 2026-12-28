import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import {
  HiMiniPause,
  HiMiniPlay,
  HiMiniSpeakerWave,
  HiMiniSpeakerXMark,
  HiOutlineArrowPath,
  HiOutlineChevronDown,
  HiOutlineExclamationCircle
} from 'react-icons/hi2'
import { LuAudioLines, LuCheck } from 'react-icons/lu'
import { t } from '../../i18n'
import {
  AUDIO_RATES,
  audioDisplayName,
  audioSourceKey,
  formatAudioClock,
  useAudioPlayback,
  useRightAudioSourceKey
} from './audioPlayback'
import { useAudioPanelActions } from './audioPanelContext'
import './audio-preview.css'

type Props = {
  source: string
  /** Markdown alt text or the file name shown in the conversation. */
  name?: string
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value))

/**
 * Compact 40px audio bar embedded in a conversation message. While the same source is shown
 * as a card in the right panel the bar collapses to one quiet status line that takes playback
 * back; both surfaces drive the same AudioSession, so progress, rate and volume stay in sync.
 */
export default function InlineAudioBar({ source, name }: Props) {
  const { open: onOpenInPanel, takeBack: onTakeBack } = useAudioPanelActions()
  const { session, state } = useAudioPlayback(source)
  const handed = useRightAudioSourceKey() === audioSourceKey(source)
  const [menuOpen, setMenuOpen] = useState(false)
  const [volOpen, setVolOpen] = useState(false)
  const [dragging, setDragging] = useState(false)
  const mainRef = useRef<HTMLDivElement>(null)
  const volumeRef = useRef<HTMLDivElement>(null)
  const rateRef = useRef<HTMLDivElement>(null)
  const volumeWrapRef = useRef<HTMLDivElement>(null)
  const displayName = name || audioDisplayName(source)

  const busy = state.status === 'loading' || state.status === 'preparing'
  const failed = state.status === 'failed' || state.status === 'missing'
  const ready = state.status === 'ready'
  const duration = state.duration
  const current = clamp(state.current, 0, duration || 0)
  const percent = duration > 0 ? (current / duration) * 100 : 0
  const volumeShown = state.muted ? 0 : state.volume

  // Any popover closes on a press outside its own wrapper, and Escape closes it too.
  useEffect(() => {
    if (!menuOpen && !volOpen) return
    const onPointerDown = (event: globalThis.PointerEvent): void => {
      const target = event.target as Node | null
      if (menuOpen && !rateRef.current?.contains(target)) setMenuOpen(false)
      if (volOpen && !volumeWrapRef.current?.contains(target)) setVolOpen(false)
    }
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      setMenuOpen(false)
      setVolOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen, volOpen])

  const seekToClientX = (clientX: number): void => {
    const rect = mainRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0 || duration <= 0) return
    session.seek(clamp((clientX - rect.left) / rect.width, 0, 1) * duration)
  }

  const onMainPointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    if (handed) {
      onTakeBack(source)
      return
    }
    if (!ready) return
    if ((event.target as HTMLElement).closest('button')) return
    event.currentTarget.setPointerCapture(event.pointerId)
    setDragging(true)
    seekToClientX(event.clientX)
  }

  const onMainPointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (!dragging) return
    if (event.currentTarget.hasPointerCapture(event.pointerId)) seekToClientX(event.clientX)
  }

  const endDrag = (): void => {
    setDragging(false)
  }

  const onRailKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (!ready) return
    let next: number | null = null
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      next = current + (event.key === 'ArrowRight' ? 5 : -5)
    } else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = Math.max(0, duration - 0.05)
    else return
    event.preventDefault()
    event.stopPropagation()
    session.seek(clamp(next, 0, Math.max(0, duration - 0.02)))
  }

  const volumeFromClientX = (clientX: number): void => {
    const rect = volumeRef.current?.getBoundingClientRect()
    if (!rect || rect.width <= 0) return
    session.setVolume(clamp((clientX - rect.left) / rect.width, 0, 1) * 100)
  }

  const onVolumePointerDown = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return
    event.stopPropagation()
    event.currentTarget.setPointerCapture(event.pointerId)
    volumeFromClientX(event.clientX)
  }

  const onVolumePointerMove = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.currentTarget.hasPointerCapture(event.pointerId)) volumeFromClientX(event.clientX)
  }

  const onVolumeKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      event.preventDefault()
      event.stopPropagation()
      session.setVolume(clamp(state.volume + (event.key === 'ArrowRight' ? 5 : -5), 0, 100))
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      event.stopPropagation()
      session.setVolume(event.key === 'Home' ? 0 : 100)
    }
  }

  const onPlay = (): void => {
    if (handed) {
      onTakeBack(source)
      return
    }
    if (ready) {
      session.toggle()
      return
    }
    if (failed) {
      session.retry()
      onOpenInPanel(source)
    }
  }

  const onName = (): void => {
    if (handed) {
      onTakeBack(source)
      return
    }
    setMenuOpen(false)
    setVolOpen(false)
    onOpenInPanel(source)
  }

  const onRetry = (): void => {
    session.retry()
    onOpenInPanel(source)
  }

  const playLabel = handed
    ? t(($) => $.editors.audioHandedToggle)
    : failed
      ? t(($) => $.editors.audioFailedToggle)
      : state.playing
        ? t(($) => $.editors.audioPause)
        : t(($) => $.editors.audioPlay)

  const statusText = handed
    ? t(($) => $.editors.audioHandedStatus)
    : state.status === 'preparing'
      ? `${t(($) => $.editors.audioPreparing)} ${Math.floor(state.progress)}%`
      : t(($) => $.editors.audioLoading)

  const volumeIconMuted = state.muted || state.volume === 0

  return (
    <div
      className="nc-audio-inline-host"
      data-testid="workbench-audio-inline"
      data-source={source}
      data-audio-state={handed ? 'handed' : state.status}
    >
      <div
        className="nc-ab"
        role="group"
        aria-label={displayName}
        data-playing={!handed && state.playing}
        data-busy={!handed && busy}
        data-failed={!handed && failed}
        data-handed={handed}
        data-dragging={dragging}
      >
        <button type="button" className="nc-ab-play" aria-label={playLabel} onClick={onPlay}>
          {handed ? (
            <LuAudioLines aria-hidden />
          ) : failed ? (
            <HiOutlineExclamationCircle aria-hidden />
          ) : state.playing ? (
            <HiMiniPause aria-hidden />
          ) : (
            <HiMiniPlay aria-hidden />
          )}
        </button>

        <div
          ref={mainRef}
          className="nc-ab-main"
          onPointerDown={onMainPointerDown}
          onPointerMove={onMainPointerMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          <div className="nc-ab-state">
            {!handed ? <span className="nc-ab-spin" aria-hidden /> : null}
            <div className="nc-ab-msg" role={busy || handed ? 'status' : undefined}>
              <span className="nc-ab-msg-text">{statusText}</span>
            </div>
            {!handed ? (
              <div className="nc-ab-prog">
                <i style={{ width: `${state.progress}%` }} />
              </div>
            ) : null}
          </div>
          <div className="nc-ab-meta">
            <button
              type="button"
              className="nc-ab-name"
              aria-label={t(($) => $.editors.audioOpenInPanel)}
              aria-haspopup="dialog"
              title={displayName}
              onClick={(event) => {
                event.stopPropagation()
                onName()
              }}
            >
              {displayName}
            </button>
            <span className="nc-ab-time">
              <b className="nc-ab-cur">{formatAudioClock(current)}</b> /{' '}
              {formatAudioClock(duration)}
            </span>
          </div>
          {ready ? (
            <div
              className="nc-ab-rail"
              role="slider"
              tabIndex={0}
              aria-label={t(($) => $.editors.audioProgress)}
              aria-valuemin={0}
              aria-valuemax={Math.round(duration)}
              aria-valuenow={Math.round(current)}
              aria-valuetext={`${formatAudioClock(current)} / ${formatAudioClock(duration)}`}
              onKeyDown={onRailKeyDown}
            >
              <div className="nc-ab-fill" style={{ width: `${percent}%` }} />
            </div>
          ) : (
            <div className="nc-ab-rail" aria-hidden="true">
              <div className="nc-ab-fill" style={{ width: `${percent}%` }} />
            </div>
          )}
        </div>

        <div className="nc-ab-tools nc-ab-main-tools">
          <div className="nc-ab-rate-wrap" ref={rateRef}>
            <button
              type="button"
              className="nc-ab-tool nc-ab-tool-rate"
              aria-label={t(($) => $.editors.audioRate)}
              aria-haspopup="menu"
              aria-expanded={menuOpen && !handed && !failed}
              disabled={handed}
              onClick={() => {
                setVolOpen(false)
                setMenuOpen((open) => !open)
              }}
            >
              <span>{state.rate}×</span>
              <HiOutlineChevronDown aria-hidden />
            </button>
            <div className="nc-ab-rate-menu" role="menu" data-open={menuOpen && !handed}>
              {AUDIO_RATES.map((rate) => {
                const active = rate === state.rate
                return (
                  <button
                    key={rate}
                    type="button"
                    role="menuitemradio"
                    className="nc-ab-rate-item"
                    aria-checked={active}
                    onClick={() => {
                      session.setRate(rate)
                      setMenuOpen(false)
                    }}
                  >
                    {rate}×
                    {active ? <LuCheck aria-hidden /> : null}
                  </button>
                )
              })}
            </div>
          </div>
          <div className="nc-ab-vol-wrap" ref={volumeWrapRef}>
            <button
              type="button"
              className="nc-ab-tool nc-ab-tool-mute"
              aria-label={t(($) => $.editors.audioVolume)}
              aria-haspopup="dialog"
              aria-expanded={volOpen && !handed && !failed}
              disabled={handed}
              onClick={() => {
                setMenuOpen(false)
                setVolOpen((open) => !open)
              }}
            >
              {volumeIconMuted ? <HiMiniSpeakerXMark aria-hidden /> : <HiMiniSpeakerWave aria-hidden />}
            </button>
            <div className="nc-ab-vol-pop" data-open={volOpen && !handed}>
              <div
                ref={volumeRef}
                className="nc-ab-vrail"
                role="slider"
                tabIndex={0}
                aria-label={t(($) => $.editors.audioVolume)}
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={state.volume}
                aria-valuetext={
                  state.muted
                    ? t(($) => $.editors.audioMuted)
                    : t(($) => $.editors.audioVolumePercent, { value1: String(state.volume) })
                }
                onPointerDown={onVolumePointerDown}
                onPointerMove={onVolumePointerMove}
                onPointerUp={() => {}}
                onPointerCancel={() => {}}
                onKeyDown={onVolumeKeyDown}
              >
                <div className="nc-ab-vtrack">
                  <div className="nc-ab-vfill" style={{ width: `${volumeShown}%` }} />
                </div>
                <div className="nc-ab-vthumb" style={{ left: `${volumeShown}%` }} />
              </div>
              <span className="nc-ab-vol-val">{state.muted ? 0 : state.volume}</span>
            </div>
          </div>
        </div>

        <div className="nc-ab-tools nc-ab-fail-tools">
          <button
            type="button"
            className="nc-ab-tool nc-ab-tool-retry"
            aria-label={t(($) => $.common.retry)}
            onClick={onRetry}
          >
            <HiOutlineArrowPath aria-hidden />
            <span>{t(($) => $.common.retry)}</span>
          </button>
        </div>
      </div>
    </div>
  )
}
