import { useLayoutEffect, useRef, useState } from 'react'
import { App, Tooltip } from 'antd'
import { LuMic, LuX } from 'react-icons/lu'
import { t } from '../../../i18n'
import { captureSpeech } from './captureSpeech'

type Phase = 'idle' | 'loading' | 'consent' | 'installing' | 'recording' | 'transcribing'
type Reply = { type: 'draft'; text: string } | { type: 'ready' | 'initializing' | 'error' }
type Props = { onText: (text: string) => void; setBusy: (busy: boolean) => void }

export function VoiceInput({ onText, setBusy }: Props): React.JSX.Element {
  const { message } = App.useApp()
  const [phase, setPhase] = useState<Phase>('idle')
  const [percent, setPercent] = useState(0)
  const [levels, setLevels] = useState<number[]>([])
  const worker = useRef<Worker | null>(null)
  const mic = useRef<ReturnType<typeof captureSpeech> | null>(null)
  const timer = useRef(0)
  const loading = useRef(false)
  const generation = useRef(0)
  const append = useRef(onText)
  useLayoutEffect(() => {
    append.current = onText
  }, [onText])

  function dispose(): void {
    generation.current++
    clearTimeout(timer.current)
    mic.current?.close()
    mic.current = null
    worker.current?.terminate()
    worker.current = null
  }

  function reset(): void {
    dispose()
    setPhase('idle')
    setBusy(false)
  }

  function idle(): void {
    clearTimeout(timer.current)
    setPhase('idle')
    setBusy(false)
    timer.current = window.setTimeout(dispose, 60000)
  }

  function cancel(): void {
    if (loading.current) void window.api.voicePack('cancel').catch(() => undefined)
    loading.current = false
    reset()
  }

  useLayoutEffect(() => {
    const progress = window.api.onVoiceProgress?.(setPercent)
    const hide = (): void => {
      if (document.hidden) cancel()
    }
    document.addEventListener('visibilitychange', hide)
    return () => {
      progress?.()
      document.removeEventListener('visibilitychange', hide)
      cancel()
    }
  }, [])

  function fail(microphone = false): void {
    reset()
    void message.warning(
      microphone ? t(($) => $.workbench.voice.mic) : t(($) => $.workbench.voice.failed)
    )
  }

  function finish(): void {
    if (!mic.current) return
    clearTimeout(timer.current)
    setPhase('transcribing')
    mic.current.finish()
    timer.current = window.setTimeout(() => fail(), 30000)
  }

  function record(engine: Worker): void {
    setLevels([])
    let last = 0
    try {
      mic.current = captureSpeech(engine, {
        started() {
          setPhase('recording')
          timer.current = window.setTimeout(finish, 60000)
        },
        sound(level) {
          const now = performance.now()
          if (now - last < 50) return
          last = now
          setLevels((previous) => [...previous.slice(-55), level])
        },
        failed: () => fail(true)
      })
    } catch {
      fail(true)
    }
  }

  async function start(install: boolean): Promise<void> {
    const current = ++generation.current
    clearTimeout(timer.current)
    setBusy(true)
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
          idle()
          void message.success(t(($) => $.workbench.voice.ready))
        } else if (data.type === 'draft') {
          mic.current = null
          idle()
          if (data.text) append.current(data.text)
          else void message.info(t(($) => $.workbench.voice.empty))
        }
      }
      engine.postMessage(
        { type: 'load', parts },
        parts.map((p) => p.buffer as ArrayBuffer)
      )
    } catch {
      if (generation.current === current) {
        loading.current = false
        fail()
      }
    }
  }

  const button =
    'inline-flex h-7 w-7 shrink-0 items-center justify-center rounded-full hover:bg-[var(--notion-surface)]'
  if (phase === 'idle')
    return (
      <Tooltip title={t(($) => $.workbench.voice.start)}>
        <button
          type="button"
          className={button}
          aria-label={t(($) => $.workbench.voice.start)}
          onClick={() => void start(false)}
        >
          <LuMic size={18} />
        </button>
      </Tooltip>
    )
  return (
    <div className="flex w-full items-center gap-3 text-[13px] text-[var(--notion-text-soft)]">
      <button
        type="button"
        className={button}
        aria-label={t(($) => $.workbench.voice.cancel)}
        onClick={cancel}
      >
        <LuX size={18} />
      </button>
      {phase === 'consent' ? (
        <>
          <span className="flex-1">{t(($) => $.workbench.voice.consent)}</span>
          <button type="button" className="shrink-0 underline" onClick={() => void start(true)}>
            {t(($) => $.workbench.voice.install)}
          </button>
        </>
      ) : phase === 'recording' ? (
        <>
          <div className="flex h-7 min-w-0 flex-1 items-center justify-center gap-[3px] overflow-hidden">
            {Array.from({ length: 56 }, (_, i) => (
              <i
                key={i}
                className="w-[3px] rounded-full bg-current"
                style={{ height: 3 + 22 * (levels[i - 56 + levels.length] || 0) }}
              />
            ))}
          </div>
          <button
            type="button"
            className={button}
            aria-label={t(($) => $.workbench.voice.stop)}
            onClick={finish}
          >
            <span className="size-3 rounded-sm bg-current" />
          </button>
        </>
      ) : phase === 'installing' ? (
        <>
          <progress className="h-1.5 min-w-0 flex-1 accent-current" value={percent} max={100} />
          {percent}%
        </>
      ) : (
        <span role="status">
          {phase === 'loading'
            ? t(($) => $.workbench.voice.loading)
            : t(($) => $.workbench.voice.transcribing)}
        </span>
      )}
    </div>
  )
}
