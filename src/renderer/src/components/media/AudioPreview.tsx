import { useEffect, useId, useRef, useState } from 'react'
import { App } from 'antd'
import {
  HiArrowTopRightOnSquare,
  HiMiniPause,
  HiMiniPlay,
  HiMiniSpeakerWave,
  HiMiniSpeakerXMark,
  HiOutlineArrowPath,
  HiOutlineChevronDown,
  HiOutlineExclamationCircle
} from 'react-icons/hi2'
import { LuCheck } from 'react-icons/lu'
import FileIcon from '../FileIcon'
import { t } from '../../i18n'
import {
  AUDIO_RATES,
  audioDisplayName,
  formatAudioClock,
  publishRightAudioSource,
  useAudioPlayback,
  type AudioPlaybackState,
  type AudioSession
} from './audioPlayback'
import './audio-preview.css'

type Props = {
  source: string
  name?: string
}

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value))

type RailProps = {
  /** 0–1 position of the filled part. */
  ratio: number
  slotClassName: string
  fillClassName: string
  thumbClassName: string
  label: string
  min: number
  max: number
  now: number
  valueText: string
  onScrub: (ratio: number) => void
  onStep: (direction: number) => void
  onJump: (edge: 'start' | 'end') => void
}

/** Pointer + keyboard slider used by the right card's progress and volume rails. */
function AudioRail({
  ratio,
  slotClassName,
  fillClassName,
  thumbClassName,
  label,
  min,
  max,
  now,
  valueText,
  onScrub,
  onStep,
  onJump
}: RailProps) {
  const ref = useRef<HTMLDivElement>(null)
  const ratioAt = (clientX: number): number => {
    const rect = ref.current?.getBoundingClientRect()
    return rect && rect.width > 0 ? clamp((clientX - rect.left) / rect.width, 0, 1) : 0
  }
  const shown = `${clamp(ratio, 0, 1) * 100}%`
  return (
    <div
      ref={ref}
      className={slotClassName}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={now}
      aria-valuetext={valueText}
      onPointerDown={(event) => {
        if (event.button !== 0) return
        event.currentTarget.setPointerCapture(event.pointerId)
        onScrub(ratioAt(event.clientX))
      }}
      onPointerMove={(event) => {
        if (event.currentTarget.hasPointerCapture(event.pointerId))
          onScrub(ratioAt(event.clientX))
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          event.stopPropagation()
          onStep(event.key === 'ArrowRight' ? 1 : -1)
        } else if (event.key === 'Home' || event.key === 'End') {
          event.preventDefault()
          event.stopPropagation()
          onJump(event.key === 'Home' ? 'start' : 'end')
        }
      }}
    >
      <div className={slotClassName.replace('rail', 'track')}>
        <div className={fillClassName} style={{ width: shown }} />
      </div>
      <div className={thumbClassName} style={{ left: shown }} />
    </div>
  )
}

/**
 * Audio card in the right panel: accent-blue progress rail with a thumb, volume and rate.
 * It renders the shared AudioSession for its source, so collapsing the panel hands playback
 * straight back to any inline bar in the conversation.
 */
export default function AudioPreview({ source, name }: Props) {
  const { session, state } = useAudioPlayback(source)
  const displayName = name || audioDisplayName(source)
  useEffect(() => publishRightAudioSource(source), [source])

  return (
    <div className="nc-audio-canvas" data-testid="workbench-audio-preview-canvas">
      <div className="nc-audio-card" data-testid="workbench-audio-preview">
        <div className="nc-ap-inner">
          <div className="nc-ap-head">
            <span className="nc-ap-file">
              <FileIcon kind="audio" className="size-[18px] shrink-0" />
            </span>
            <span className="nc-ap-name" title={displayName}>
              {displayName}
            </span>
          </div>
          <div className="nc-ap-body">
            {state.status === 'ready' ? (
              <AudioCardControls session={session} state={state} />
            ) : (
              <AudioStatus session={session} state={state} source={source} />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}

function AudioCardControls({ session, state }: { session: AudioSession; state: AudioPlaybackState }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const menuWrapRef = useRef<HTMLDivElement>(null)
  const duration = state.duration
  const current = clamp(state.current, 0, duration || 0)
  const volumeShown = state.muted ? 0 : state.volume
  const menuId = useId()

  useEffect(() => {
    if (!menuOpen) return
    const close = (event: globalThis.PointerEvent): void => {
      if (!menuWrapRef.current?.contains(event.target as Node | null)) setMenuOpen(false)
    }
    document.addEventListener('pointerdown', close)
    return () => document.removeEventListener('pointerdown', close)
  }, [menuOpen])

  return (
    <>
      <div className="nc-ap-main">
        <button
          type="button"
          className="nc-ap-play"
          aria-label={
            state.playing ? t(($) => $.editors.audioPause) : t(($) => $.editors.audioPlay)
          }
          onClick={() => session.toggle()}
        >
          {state.playing ? <HiMiniPause aria-hidden /> : <HiMiniPlay aria-hidden />}
        </button>
        <AudioRail
          slotClassName="nc-ap-rail"
          fillClassName="nc-ap-fill"
          thumbClassName="nc-ap-thumb"
          label={t(($) => $.editors.audioProgress)}
          min={0}
          max={Math.round(duration)}
          now={Math.round(current)}
          valueText={`${formatAudioClock(current)} / ${formatAudioClock(duration)}`}
          ratio={duration > 0 ? current / duration : 0}
          onScrub={(ratio) => session.seek(ratio * duration)}
          onStep={(direction) => session.seek(current + direction * 5)}
          onJump={(edge) => session.seek(edge === 'start' ? 0 : Math.max(0, duration - 0.05))}
        />
        <div className="nc-ap-times">
          <span className="nc-ap-cur">{formatAudioClock(current)}</span>
          <span className="nc-ap-tot">/ {formatAudioClock(duration)}</span>
        </div>
      </div>
      <div className="nc-ap-sub">
        <div className="nc-ap-vol">
          <button
            type="button"
            className="nc-ap-ibtn nc-ap-mute"
            aria-label={
              state.muted ? t(($) => $.editors.audioUnmute) : t(($) => $.editors.audioMute)
            }
            onClick={() => session.toggleMute()}
          >
            {state.muted ? <HiMiniSpeakerXMark aria-hidden /> : <HiMiniSpeakerWave aria-hidden />}
          </button>
          <AudioRail
            slotClassName="nc-ap-vrail"
            fillClassName="nc-ap-vfill"
            thumbClassName="nc-ap-vthumb"
            label={t(($) => $.editors.audioVolume)}
            min={0}
            max={100}
            now={state.volume}
            valueText={
              state.muted
                ? t(($) => $.editors.audioMuted)
                : t(($) => $.editors.audioVolumePercent, { value1: String(state.volume) })
            }
            ratio={volumeShown / 100}
            onScrub={(ratio) => session.setVolume(ratio * 100)}
            onStep={(direction) => session.setVolume(state.volume + direction * 5)}
            onJump={(edge) => session.setVolume(edge === 'start' ? 0 : 100)}
          />
        </div>
        <div className="nc-ap-rate-wrap" ref={menuWrapRef}>
          <button
            type="button"
            className="nc-ap-rate"
            aria-label={t(($) => $.editors.audioRate)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            aria-controls={menuId}
            onClick={() => setMenuOpen((open) => !open)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setMenuOpen(false)
            }}
          >
            <span className="nc-ap-rate-val">{state.rate}×</span>
            <HiOutlineChevronDown aria-hidden />
          </button>
          <div className="nc-ap-rate-menu" id={menuId} role="menu" data-open={menuOpen}>
            {AUDIO_RATES.map((rate) => {
              const active = rate === state.rate
              return (
                <button
                  key={rate}
                  type="button"
                  role="menuitemradio"
                  className="nc-ap-rate-item"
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
      </div>
    </>
  )
}

function AudioStatus({
  session,
  state,
  source
}: {
  session: AudioSession
  state: AudioPlaybackState
  source: string
}) {
  const { message } = App.useApp()
  const labelId = useId()
  if (state.status === 'missing') {
    return (
      <div className="nc-ap-status" role="status" aria-live="polite">
        <HiOutlineExclamationCircle className="nc-ap-alert" aria-hidden />
        <strong>{t(($) => $.editors.audioUnavailable)}</strong>
        <span className="nc-ap-subtext">{t(($) => $.editors.audioMayHaveMoved)}</span>
      </div>
    )
  }
  if (state.status === 'failed') {
    const openSystem = async (): Promise<void> => {
      const result = /^https?:\/\//iu.test(source)
        ? await window.api.openExternal(source)
        : await window.api.openPath(source)
      if (!result.success)
        void message.error(result.error || t(($) => $.workbench.couldNotOpen))
    }
    return (
      <div className="nc-ap-status" role="status" aria-live="polite" aria-labelledby={labelId}>
        <HiOutlineExclamationCircle className="nc-ap-alert" aria-hidden />
        <strong id={labelId}>{t(($) => $.editors.audioCannotPlay)}</strong>
        <span className="nc-ap-subtext">{t(($) => $.editors.audioRetryOrOpen)}</span>
        <div className="nc-ap-actions">
          <button type="button" className="nc-ap-btn primary" onClick={() => session.retry()}>
            <HiOutlineArrowPath aria-hidden />
            {t(($) => $.common.retry)}
          </button>
          <button type="button" className="nc-ap-btn secondary" onClick={() => void openSystem()}>
            {t(($) => $.editors.openAudioWithSystem)}
            <HiArrowTopRightOnSquare aria-hidden />
          </button>
        </div>
      </div>
    )
  }
  if (state.status === 'loading') {
    return (
      <div className="nc-ap-status" role="status" aria-live="polite">
        <span className="nc-ap-spin" aria-hidden />
        <span className="nc-ap-hint">{t(($) => $.editors.audioLoading)}</span>
      </div>
    )
  }
  return (
    <div className="nc-ap-status" role="status" aria-live="polite">
      <span className="nc-ap-spin" aria-hidden />
      <span className="nc-ap-hint">{t(($) => $.editors.audioPreparing)}</span>
      <div className="nc-ap-prep">
        <div className="nc-ap-ptrack">
          <div className="nc-ap-pfill" style={{ width: `${state.progress}%` }} />
        </div>
        <span className="nc-ap-pct">{Math.floor(state.progress)}%</span>
      </div>
    </div>
  )
}