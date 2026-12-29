import { useMemo, useSyncExternalStore } from 'react'
import type { AudioPreviewSnapshot } from '../../../../shared/preview'

type AudioPlaybackStatus = 'loading' | 'preparing' | 'ready' | 'failed' | 'missing'

export type AudioPlaybackState = {
  status: AudioPlaybackStatus
  playing: boolean
  current: number
  duration: number
  /** 0–100 while the source is being prepared. */
  progress: number
  rate: number
  /** 0–100: what the user set, kept while muted. */
  volume: number
  muted: boolean
}

export const AUDIO_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]

const RELEASE_DELAY_MS = 15_000
const POLL_INTERVAL_MS = 250

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value))

const pad = (value: number): string => String(value).padStart(2, '0')

/** `mm:ss`, or `h:mm:ss` from one hour on. */
export const formatAudioClock = (seconds: number): string => {
  const total = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const rest = total % 60
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${pad(minutes)}:${pad(rest)}`
}

/** Local paths share one key across Windows slash/case differences; URLs stay exact. */
export const audioSourceKey = (source: string): string => {
  if (/^https?:\/\//iu.test(source)) return source
  const normalized = source.replace(/\\/g, '/').replace(/\/+$/u, '')
  return /^[a-zA-Z]:\//u.test(normalized) ? normalized.toLowerCase() : normalized
}

export const audioDisplayName = (source: string, fallback = ''): string => {
  if (/^https?:\/\//iu.test(source)) {
    try {
      const name = new URL(source).pathname.split('/').filter(Boolean).pop()
      if (name) return decodeURIComponent(name)
    } catch {
      /* fall through to the fallback */
    }
  } else {
    const name = source.replace(/\\/g, '/').split('/').filter(Boolean).pop()
    if (name) return name
  }
  return fallback || source
}

const initialState = (): AudioPlaybackState => ({
  status: 'loading',
  playing: false,
  current: 0,
  duration: 0,
  progress: 0,
  rate: 1,
  volume: 100,
  muted: false
})

const sessions = new Map<string, AudioSession>()

function pauseOtherSessions(current: AudioSession): void {
  for (const session of sessions.values()) {
    if (session !== current) session.pause()
  }
}

/**
 * One audio element per source shared by every surface showing that source. The inline bar
 * and the right-hand card only render the same state; whichever surface is visible last
 * keeps control, and playing one source pauses the others.
 */
export class AudioSession {
  readonly key: string
  readonly source: string
  private readonly local: boolean
  private state: AudioPlaybackState = initialState()
  private readonly listeners = new Set<() => void>()
  private audio: HTMLAudioElement | null = null
  private snapshot: AudioPreviewSnapshot | null = null
  private snapshotId: string | null = null
  private started = false
  private disposed = false
  private attempts = 0
  private pollTimer: number | null = null
  private releaseTimer: number | null = null
  private refs = 0
  private lastVolume = 100

  constructor(source: string) {
    this.source = source
    this.key = audioSourceKey(source)
    this.local = !/^https?:\/\//iu.test(source)
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    this.refs += 1
    if (this.releaseTimer !== null) {
      window.clearTimeout(this.releaseTimer)
      this.releaseTimer = null
      if (this.local && this.snapshotId && this.state.status === 'ready') {
        this.update({ status: 'loading' })
        void this.open(this.snapshotId)
      } else if (this.state.status === 'preparing') {
        this.poll()
      }
    }
    if (!this.started) {
      this.started = true
      void this.open()
    }
    return () => {
      this.listeners.delete(listener)
      this.refs -= 1
      if (this.refs === 0) this.suspend()
    }
  }

  getState = (): AudioPlaybackState => this.state

  play(): void {
    const audio = this.audio
    if (this.state.status !== 'ready' || !audio) return
    void audio.play().catch(() => {
      /* The `error` event reports decode failures; blocked playback simply stays paused. */
    })
  }

  pause(): void {
    const audio = this.audio
    if (audio && !audio.paused) audio.pause()
  }

  toggle(): void {
    if (this.state.playing) this.pause()
    else this.play()
  }

  seek(seconds: number): void {
    const audio = this.audio
    const duration = this.state.duration
    if (!audio || this.state.status !== 'ready' || duration <= 0) return
    const target = clamp(seconds, 0, duration)
    try {
      audio.currentTime = Math.min(target, Math.max(0, duration - 0.02))
    } catch {
      /* seeking before the element is seekable is ignored */
    }
    this.update({ current: target })
  }

  setRate(rate: number): void {
    this.update({ rate })
    if (this.audio) {
      this.audio.defaultPlaybackRate = rate
      this.audio.playbackRate = rate
    }
  }

  setVolume(value: number, fromUser = true): void {
    const volume = clamp(Math.round(value), 0, 100)
    if (volume > 0) this.lastVolume = volume
    const muted = fromUser && volume > 0 ? false : this.state.muted
    this.update({ volume, muted })
    this.applyVolume()
  }

  toggleMute(): void {
    if (this.state.muted) {
      const volume = this.state.volume === 0 ? this.lastVolume || 100 : this.state.volume
      this.update({ muted: false, volume })
    } else {
      if (this.state.volume > 0) this.lastVolume = this.state.volume
      this.update({ muted: true })
    }
    this.applyVolume()
  }

  retry(): void {
    if (this.state.status !== 'failed' && this.state.status !== 'missing') return
    this.detachAudio()
    this.clearPoll()
    this.releaseSnapshot()
    this.snapshot = null
    this.attempts = 1
    this.update({
      status: 'loading',
      playing: false,
      current: 0,
      duration: 0,
      progress: 0
    })
    void this.open()
  }

  private update(partial: Partial<AudioPlaybackState>): void {
    if (this.disposed) return
    this.state = { ...this.state, ...partial }
    this.listeners.forEach((listener) => listener())
  }

  private async open(resumeId?: string): Promise<void> {
    if (this.local) {
      const exists = await window.api.fileExists(this.source).catch(() => false)
      if (this.disposed) return
      if (!exists) {
        this.releaseSnapshot()
        this.fail('missing')
        return
      }
    }
    try {
      const snapshot = await window.api.previewAudioOpen({ source: this.source, resumeId })
      if (this.disposed) {
        void window.api.previewResourceRelease(snapshot.id).catch(() => {})
        return
      }
      if (resumeId === snapshot.id) {
        this.update({ status: 'ready' })
        return
      }
      if (resumeId) {
        this.detachAudio()
        this.releaseSnapshot()
        this.update({ current: 0, duration: 0, playing: false })
      }
      this.snapshot = snapshot
      this.snapshotId = snapshot.id
      this.attempts = 0
      if (snapshot.status === 'failed') {
        this.fail('failed')
        return
      }
      if (snapshot.status === 'converting') {
        this.update({ status: 'preparing', progress: snapshot.progress ?? 0, playing: false })
        this.poll()
        return
      }
      this.attach(snapshot)
    } catch {
      this.releaseSnapshot()
      this.fail('failed')
    }
  }

  private attach(snapshot: AudioPreviewSnapshot): void {
    this.detachAudio()
    const audio = new Audio()
    audio.preload = 'metadata'
    audio.defaultPlaybackRate = this.state.rate
    audio.playbackRate = this.state.rate
    audio.muted = this.state.muted
    audio.volume = this.state.muted ? 0 : this.state.volume / 100
    this.audio = audio
    audio.onloadedmetadata = () => {
      if (this.audio !== audio || this.disposed) return
      const duration = Number.isFinite(audio.duration)
        ? audio.duration
        : Number(snapshot.duration) || 0
      this.update({
        status: 'ready',
        duration,
        current: 0,
        progress: 0,
        playing: !audio.paused
      })
    }
    audio.ontimeupdate = () => {
      if (this.audio !== audio || this.disposed) return
      this.update({ current: audio.currentTime })
    }
    audio.onplay = () => {
      if (this.audio !== audio || this.disposed) return
      pauseOtherSessions(this)
      this.update({ playing: true })
    }
    audio.onpause = () => {
      if (this.audio !== audio || this.disposed) return
      this.update({ playing: false })
    }
    audio.onended = () => {
      if (this.audio !== audio || this.disposed) return
      try {
        audio.currentTime = 0
      } catch {
        /* ignore */
      }
      this.update({ playing: false, current: 0 })
    }
    audio.onerror = () => {
      if (this.audio === audio) this.handlePlaybackFailure()
    }
    audio.src = snapshot.url
    audio.load()
  }

  private handlePlaybackFailure(): void {
    if (this.disposed) return
    if (this.attempts >= 2 || !this.snapshotId) {
      this.fail('failed')
      return
    }
    const id = this.snapshotId
    this.attempts += 1
    this.detachAudio()
    this.update({ status: 'preparing', playing: false, current: 0, progress: 0 })
    void this.requestConversion(id)
  }

  private async requestConversion(id: string): Promise<void> {
    try {
      const next = await window.api.previewAudioConvert({
        id,
        forceTranscode: this.attempts > 1 || Boolean(this.snapshot?.converted)
      })
      if (this.disposed || this.snapshotId !== id) return
      this.snapshot = next
      if (next.status === 'converting') {
        this.update({ status: 'preparing', progress: next.progress ?? 0 })
        this.poll()
        return
      }
      if (next.status === 'failed') {
        this.fail('failed')
        return
      }
      this.update({ status: 'loading', progress: 0 })
      this.attach(next)
    } catch {
      this.fail('failed')
    }
  }

  private poll(): void {
    if (this.pollTimer !== null || this.disposed) return
    const tick = async (): Promise<void> => {
      this.pollTimer = null
      const id = this.snapshotId
      if (!id || this.disposed) return
      try {
        const next = await window.api.previewAudioGet(id)
        if (this.disposed || this.snapshotId !== id) return
        this.snapshot = next
        if (next.status === 'converting') {
          this.update({ status: 'preparing', progress: next.progress ?? this.state.progress })
          this.pollTimer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
          return
        }
        if (next.status === 'ready') {
          this.update({ status: 'loading', progress: 100 })
          this.attach(next)
          return
        }
        this.fail('failed')
      } catch {
        this.fail('failed')
      }
    }
    this.pollTimer = window.setTimeout(() => void tick(), POLL_INTERVAL_MS)
  }

  private fail(status: 'failed' | 'missing'): void {
    this.clearPoll()
    this.detachAudio()
    this.update({
      status,
      playing: false,
      current: 0,
      duration: 0,
      progress: 0
    })
  }

  private applyVolume(): void {
    if (!this.audio) return
    this.audio.muted = this.state.muted
    this.audio.volume = this.state.muted ? 0 : this.state.volume / 100
  }

  private detachAudio(): void {
    const audio = this.audio
    this.audio = null
    if (!audio) return
    audio.onloadedmetadata = null
    audio.ontimeupdate = null
    audio.onplay = null
    audio.onpause = null
    audio.onended = null
    audio.onerror = null
    try {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
    } catch {
      /* ignore teardown errors */
    }
  }

  private clearPoll(): void {
    if (this.pollTimer === null) return
    window.clearTimeout(this.pollTimer)
    this.pollTimer = null
  }

  private releaseSnapshot(): void {
    if (!this.snapshotId) return
    const id = this.snapshotId
    this.snapshotId = null
    void window.api.previewResourceRelease(id).catch(() => {})
  }

  /** Last surface left: playback stops now, grants are released after a short grace period. */
  private suspend(): void {
    if (this.refs > 0) return
    this.clearPoll()
    if (this.audio && !this.audio.paused) this.audio.pause()
    if (this.releaseTimer === null) {
      this.releaseTimer = window.setTimeout(() => {
        this.releaseTimer = null
        this.dispose()
      }, RELEASE_DELAY_MS)
    }
  }

  dispose(): void {
    if (this.disposed) return
    this.disposed = true
    this.clearPoll()
    if (this.releaseTimer !== null) {
      window.clearTimeout(this.releaseTimer)
      this.releaseTimer = null
    }
    this.detachAudio()
    this.releaseSnapshot()
    this.listeners.clear()
    if (sessions.get(this.key) === this) sessions.delete(this.key)
  }
}

const acquireAudioSession = (source: string, key: string): AudioSession => {
  const existing = sessions.get(key)
  if (existing) return existing
  const session = new AudioSession(source)
  sessions.set(key, session)
  return session
}

export const useAudioPlayback = (
  source: string
): { session: AudioSession; state: AudioPlaybackState } => {
  const key = audioSourceKey(source)
  const session = useMemo(() => acquireAudioSession(source, key), [source, key])
  const state = useSyncExternalStore(session.subscribe, session.getState, session.getState)
  return { session, state }
}

/** The source currently shown as a card in the right panel, if any. */
let rightOwner: { key: string } | null = null
const rightListeners = new Set<() => void>()

const emitRight = (): void => {
  rightListeners.forEach((listener) => listener())
}
const getRightSourceKey = (): string | null => rightOwner?.key ?? null
const subscribeRight = (listener: () => void): (() => void) => {
  rightListeners.add(listener)
  return () => {
    rightListeners.delete(listener)
  }
}

export const publishRightAudioSource = (source: string): (() => void) => {
  const owner = { key: audioSourceKey(source) }
  rightOwner = owner
  emitRight()
  return () => {
    if (rightOwner !== owner) return
    rightOwner = null
    emitRight()
  }
}

export const useRightAudioSourceKey = (): string | null =>
  useSyncExternalStore(subscribeRight, getRightSourceKey, getRightSourceKey)
