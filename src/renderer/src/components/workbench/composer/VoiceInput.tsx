import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Tooltip } from 'antd'
import { HiArrowUp, HiStop } from 'react-icons/hi2'
import { LuCheck, LuCircleAlert, LuDownload, LuMic, LuX } from 'react-icons/lu'
import { t } from '../../../i18n'
import { captureSpeech } from './captureSpeech'

type Phase =
  | 'idle'
  | 'loading'
  | 'consent'
  | 'installing'
  | 'recording'
  | 'transcribing'
  | 'sending'
type Notice = 'ready' | 'downloadFailed' | 'mic' | 'failed' | 'empty'
type Reply = { type: 'draft'; text: string } | { type: 'ready' | 'initializing' | 'error' }
type Props = {
  onText: (text: string, send: boolean) => void
  setBusy: (busy: boolean) => void
  sendDisabledReason: string | null
  noticeTarget: HTMLDivElement | null
}

const button = 'inline-flex size-7 shrink-0 items-center justify-center rounded-full'
const secondary =
  button +
  ' bg-[var(--notion-surface)] text-[var(--notion-accent)] hover:bg-[var(--notion-surface-hover)]'
const primary =
  'bg-[var(--notion-accent)] text-[var(--notion-accent-contrast)] hover:opacity-90 disabled:bg-[var(--notion-surface)] disabled:text-[var(--notion-text-faint)]'

function ProgressRing({ percent }: { percent?: number }) {
  return (
    <svg
      width="17"
      height="17"
      viewBox="0 0 20 20"
      fill="none"
      strokeWidth="2.4"
      aria-hidden="true"
      className={percent === undefined ? 'shrink-0 motion-safe:animate-spin' : 'shrink-0'}
    >
      <circle cx="10" cy="10" r="8" stroke="var(--notion-line-strong)" />
      {percent !== 0 && (
        <circle
          cx="10"
          cy="10"
          r="8"
          stroke="var(--notion-accent-blue)"
          transform="rotate(-90 10 10)"
          strokeLinecap="round"
          pathLength="100"
          strokeDasharray={String(percent ?? 28) + ' 100'}
        />
      )}
    </svg>
  )
}

function Waveform({ levels }: { levels: number[] }) {
  // Align the most recent samples to the right and clip the oldest at narrow widths.
  const path = levels
    .map((level, i) => {
      if (level < 0.035) return ''
      const h = Math.round(Math.sqrt(level) * 10)
      return 'M' + (798 - i * 5) + ' ' + (14 - h) + 'v' + h * 2
    })
    .join('')
  return (
    <div
      role="status"
      aria-label={t(($) => $.workbench.voice.recording)}
      className="relative h-7 min-w-0 flex-1 overflow-hidden"
    >
      <svg aria-hidden="true" width="800" height="28" className="absolute right-0 top-0">
        <path
          d="M798 14H0"
          stroke="var(--notion-line-strong)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeDasharray="0 5"
        />
        <path d={path} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      </svg>
    </div>
  )
}

export function VoiceInput({
  onText,
  setBusy,
  sendDisabledReason,
  noticeTarget
}: Props): React.JSX.Element {
  const [phase, setPhase] = useState<Phase>('idle')
  const [notice, setNotice] = useState<Notice>()
  const [percent, setPercent] = useState(0)
  const [levels, setLevels] = useState<number[]>([])
  const [seconds, setSeconds] = useState(0)
  const worker = useRef<Worker | null>(null)
  const mic = useRef<ReturnType<typeof captureSpeech> | null>(null)
  const timer = useRef(0)
  const loading = useRef(false)
  const generation = useRef(0)
  const finishAction = useRef<'draft' | 'send' | null>(null)
  const append = useRef(onText)
  useLayoutEffect(() => {
    append.current = onText
  }, [onText])

  useEffect(() => {
    if (notice !== 'ready') return
    const dismiss = window.setTimeout(() => setNotice(undefined), 3800)
    return () => clearTimeout(dismiss)
  }, [notice])

  function dispose(): void {
    generation.current++
    clearTimeout(timer.current)
    finishAction.current = null
    mic.current?.close()
    mic.current = null
    worker.current?.terminate()
    worker.current = null
  }

  function idle(result?: Notice): void {
    clearTimeout(timer.current)
    setNotice(result)
    setPhase('idle')
    setBusy(false)
    if (worker.current) timer.current = window.setTimeout(dispose, 60000)
  }

  function cancel(): void {
    if (loading.current) void window.api.voicePack('cancel').catch(() => undefined)
    loading.current = false
    dispose()
    idle()
  }

  const cancelOnLeave = useEffectEvent(cancel)
  useLayoutEffect(() => {
    const progress = window.api.onVoiceProgress?.(setPercent)
    const hide = (): void => {
      if (document.hidden) cancelOnLeave()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      progress?.()
      document.removeEventListener('visibilitychange', hide)
      cancelOnLeave()
    }
  }, [])

  function fail(reason: Notice = 'failed'): void {
    dispose()
    idle(reason)
  }

  function finish(action: 'draft' | 'send'): void {
    if (!mic.current || finishAction.current) return
    finishAction.current = action
    clearTimeout(timer.current)
    setPhase(action === 'send' ? 'sending' : 'transcribing')
    mic.current.finish()
    timer.current = window.setTimeout(() => fail(), 30000)
  }

  function record(engine: Worker): void {
    setLevels([])
    setSeconds(0)
    let last = 0
    try {
      mic.current = captureSpeech(engine, {
        started() {
          setPhase('recording')
          const deadline = performance.now() + 60000
          function tick(): void {
            const left = deadline - performance.now()
            if (left <= 0) return finish('draft')
            const remaining = Math.ceil(left / 1000)
            setSeconds(remaining)
            timer.current = window.setTimeout(tick, left - (remaining - 1) * 1000)
          }
          timer.current = window.setTimeout(tick, 55000)
        },
        sound(level) {
          const now = performance.now()
          if (now - last < 50) return
          last = now
          setLevels((previous) => [level, ...previous.slice(0, 159)])
        },
        failed: () => fail('mic')
      })
    } catch {
      fail('mic')
    }
  }

  async function start(install: boolean): Promise<void> {
    const current = ++generation.current
    clearTimeout(timer.current)
    setBusy(true)
    setNotice(undefined)
    setPercent(0)
    setPhase(install ? 'installing' : 'loading')
    if (worker.current) return record(worker.current)
    try {
      loading.current = true
      const parts = await window.api.voicePack(install ? 'install' : 'load')
      if (generation.current !== current) return
      loading.current = false
      if (!parts) return setPhase('consent')
      setPhase('loading')
      const engine = new Worker(new URL('./voice/dictation.js', document.baseURI))
      worker.current = engine
      timer.current = window.setTimeout(() => fail(), 30000)
      engine.onerror = () => {
        if (worker.current === engine) fail()
      }
      engine.onmessage = ({ data }: MessageEvent<Reply>) => {
        if (worker.current !== engine) return
        if (data.type === 'error') return fail()
        if (data.type === 'ready') {
          clearTimeout(timer.current)
          if (!install) return record(engine)
          idle('ready')
        } else if (data.type === 'draft' && finishAction.current) {
          const send = finishAction.current === 'send'
          finishAction.current = null
          mic.current = null
          const text = data.text.trim()
          idle(text ? undefined : 'empty')
          if (text) append.current(text, send)
        }
      }
      engine.postMessage(
        { type: 'load', parts },
        parts.map((p) => p.buffer as ArrayBuffer)
      )
    } catch {
      if (generation.current === current) {
        const downloadFailed = install && loading.current
        loading.current = false
        fail(downloadFailed ? 'downloadFailed' : 'failed')
      }
    }
  }

  if (phase === 'idle')
    return (
      <>
        {notice &&
          noticeTarget &&
          createPortal(
            <div
              role="status"
              className="mb-2 flex min-h-7 items-center gap-2 text-[13px] text-[var(--notion-text-soft)]"
            >
              {notice === 'ready' ? (
                <LuCheck size={16} />
              ) : (
                <LuCircleAlert
                  size={16}
                  className={
                    notice === 'empty'
                      ? 'shrink-0 text-[var(--notion-yellow)]'
                      : 'shrink-0 text-[var(--notion-red)]'
                  }
                />
              )}
              <span className="flex-1">{t(($) => $.workbench.voice[notice])}</span>
              {notice !== 'ready' && (
                <button
                  type="button"
                  className="h-7 shrink-0 rounded-md px-2 text-xs text-[var(--notion-text)] hover:bg-[var(--notion-surface)]"
                  onClick={() => void start(notice === 'downloadFailed')}
                >
                  {notice === 'downloadFailed'
                    ? t(($) => $.workbench.voice.downloadAgain)
                    : notice === 'empty'
                      ? t(($) => $.workbench.voice.recordAgain)
                      : t(($) => $.workbench.voice.retry)}
                </button>
              )}
              <button
                type="button"
                aria-label={t(($) => $.workbench.voice.dismiss)}
                className={button + ' hover:bg-[var(--notion-surface)]'}
                onClick={() => setNotice(undefined)}
              >
                <LuX size={16} />
              </button>
            </div>,
            noticeTarget
          )}
        <Tooltip title={t(($) => $.workbench.voice.start)}>
          <button
            type="button"
            className={button + ' hover:bg-[var(--notion-surface)]'}
            aria-label={t(($) => $.workbench.voice.start)}
            onClick={() => void start(false)}
          >
            <LuMic size={18} />
          </button>
        </Tooltip>
      </>
    )
  const cancelLabel = t(($) => $.workbench.voice.cancel)
  if (phase === 'consent' || phase === 'installing')
    return (
      <div className="flex w-full flex-wrap items-center gap-2 text-[13px] text-[var(--notion-text-soft)]">
        {phase === 'consent' ? (
          <div className="flex min-w-[min(100%,180px)] flex-1 items-center gap-2">
            <LuDownload size={17} className="shrink-0" />
            {t(($) => $.workbench.voice.consent)}
          </div>
        ) : (
          <div
            role="progressbar"
            aria-label={t(($) => $.workbench.voice.downloading)}
            aria-valuenow={percent}
            className="flex items-center gap-2"
          >
            <ProgressRing percent={percent} />
            {t(($) => $.workbench.voice.downloading)}
            <span className="tabular-nums text-[var(--notion-text)]">{percent}%</span>
          </div>
        )}
        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            className="h-7 rounded-md px-2 hover:bg-[var(--notion-surface)]"
            onClick={cancel}
          >
            {cancelLabel}
          </button>
          {phase === 'consent' && (
            <button
              type="button"
              className={'h-7 rounded-lg px-3 text-xs ' + primary}
              onClick={() => void start(true)}
            >
              {t(($) => $.workbench.voice.install)}
            </button>
          )}
        </div>
      </div>
    )
  return (
    <div className="-mx-1.5 flex min-w-0 flex-1 items-center gap-3 text-[13px] text-[var(--notion-text-soft)]">
      <Tooltip title={cancelLabel}>
        <button type="button" className={secondary} aria-label={cancelLabel} onClick={cancel}>
          <LuX size={16} />
        </button>
      </Tooltip>
      {phase === 'recording' ? (
        <>
          <Waveform levels={levels} />
          {seconds > 0 && seconds <= 5 && (
            <span className="shrink-0 text-xs tabular-nums text-[var(--notion-yellow)]">
              {t(($) => $.workbench.voice.remaining, { seconds })}
            </span>
          )}
          <div className="flex shrink-0 items-center gap-2">
            <Tooltip title={t(($) => $.workbench.voice.stop)}>
              <button
                type="button"
                className={secondary}
                aria-label={t(($) => $.workbench.voice.stop)}
                onClick={() => finish('draft')}
              >
                <HiStop size={12} />
              </button>
            </Tooltip>
            <Tooltip title={sendDisabledReason || t(($) => $.workbench.voice.send)}>
              <span className="inline-flex">
                <button
                  type="button"
                  className={button + ' ' + primary}
                  aria-label={t(($) => $.workbench.voice.send)}
                  disabled={Boolean(sendDisabledReason)}
                  onClick={() => finish('send')}
                >
                  <HiArrowUp size={12} />
                </button>
              </span>
            </Tooltip>
          </div>
        </>
      ) : (
        <span role="status" className="flex items-center gap-2">
          <ProgressRing />
          {t(($) => $.workbench.voice[phase])}
        </span>
      )}
    </div>
  )
}
