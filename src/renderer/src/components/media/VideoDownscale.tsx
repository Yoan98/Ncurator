import { useEffect, useRef, type RefObject } from 'react'

/** Keep playback, controls and audio on the video. Only resample large reductions. */
export default function VideoDownscale({ video }: { video: RefObject<HTMLVideoElement | null> }) {
  const canvas = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const player = video.current
    const surface = canvas.current
    if (!player || !surface || !player.requestVideoFrameCallback) return

    let callback: number | undefined
    let nativePlayback = false
    let failed = false

    const stop = () => {
      if (callback !== undefined) player.cancelVideoFrameCallback(callback)
      callback = undefined
      surface.hidden = true
    }

    const refresh = () => {
      stop()
      if (
        failed ||
        player.readyState < player.HAVE_CURRENT_DATA ||
        player.seeking ||
        document.hidden ||
        document.fullscreenElement?.contains(player) ||
        document.pictureInPictureElement === player ||
        (nativePlayback && !player.paused)
      )
        return

      const { width, height } = player.getBoundingClientRect()
      const scale =
        Math.min(width / player.videoWidth, height / player.videoHeight) * window.devicePixelRatio
      if (!(scale > 0 && scale <= 0.5)) return

      const context = surface.getContext('2d')
      if (!context || context.isContextLost()) return
      const w = Math.round(player.videoWidth * scale)
      const h = Math.round(player.videoHeight * scale)
      if (surface.width !== w) surface.width = w
      if (surface.height !== h) surface.height = h
      context.imageSmoothingEnabled = true
      context.imageSmoothingQuality = 'high'

      const draw = () => {
        try {
          context.clearRect(0, 0, w, h)
          context.drawImage(player, 0, 0, w, h)
          surface.hidden = false
        } catch {
          failed = true
          stop()
        }
      }
      draw()
      if (player.paused || failed) return

      // Count missed callbacks as well as decoder drops. A busy renderer can
      // skip canvas updates even when the underlying video reports no drops.
      // totalVideoFrames includes frames decoded ahead of presentation on startup.
      let start: number | undefined
      let painted = 0
      let slow = false
      const frame: VideoFrameRequestCallback = (_, { presentedFrames }) => {
        const total = presentedFrames + player.getVideoPlaybackQuality().droppedVideoFrames
        start ??= total
        if (total - start >= 20) {
          const behind = painted < (total - start) * 0.85
          if (slow && behind) {
            nativePlayback = true
            stop()
            return
          }
          slow = behind
          start = total
          painted = 0
        }
        painted++
        draw()
        if (!failed && !player.paused) callback = player.requestVideoFrameCallback(frame)
      }
      callback = player.requestVideoFrameCallback(frame)
    }

    const observer = new ResizeObserver(refresh)
    observer.observe(player, { box: 'device-pixel-content-box' })
    const events = [
      'loadeddata',
      'resize',
      'play',
      'pause',
      'seeking',
      'seeked',
      'enterpictureinpicture',
      'leavepictureinpicture'
    ]
    for (const event of events) player.addEventListener(event, refresh)
    document.addEventListener('fullscreenchange', refresh)
    document.addEventListener('visibilitychange', refresh)
    surface.addEventListener('contextlost', stop)
    refresh()
    return () => {
      stop()
      observer.disconnect()
      for (const event of events) player.removeEventListener(event, refresh)
      document.removeEventListener('fullscreenchange', refresh)
      document.removeEventListener('visibilitychange', refresh)
      surface.removeEventListener('contextlost', stop)
    }
  }, [video])

  return <canvas ref={canvas} className="nc-video-downscale" hidden aria-hidden />
}
