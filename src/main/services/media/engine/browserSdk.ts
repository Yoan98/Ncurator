/** Browser-only scene helpers. This module is built as an offline ESM asset. */
const clamp = (value: number, min = 0, max = 1): number => Math.max(min, Math.min(max, value))
export const loadImage = async (url: string, readPixels = false): Promise<HTMLImageElement> => {
  const image = new Image()
  if (readPixels) image.crossOrigin = 'anonymous'
  image.src = url
  await image.decode()
  return image
}
export const loadVideo = (url: string, readPixels = false): Promise<HTMLVideoElement> =>
  new Promise((resolve, reject) => {
    const video = document.createElement('video')
    if (readPixels) video.crossOrigin = 'anonymous'
    video.muted = true
    video.preload = 'auto'
    video.onloadeddata = () => resolve(video)
    video.onerror = () => reject(new Error(`Cannot load ${url}`))
    video.src = url
    video.load()
  })
export const seekVideo = async (video: HTMLVideoElement, seconds: number): Promise<void> => {
  const target = clamp(seconds, 0, Math.max(0, video.duration - 0.000001))
  if (Math.abs(video.currentTime - target) < 0.000001 && video.readyState >= 2) return
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => finish(new Error('Video seek timed out')), 15000)
    const finish = (error?: Error): void => {
      clearTimeout(timeout)
      video.removeEventListener('seeked', done)
      video.removeEventListener('error', failed)
      error ? reject(error) : resolve()
    }
    const done = (): void => finish()
    const failed = (): void => finish(new Error('Video seek failed'))
    video.addEventListener('seeked', done, { once: true })
    video.addEventListener('error', failed, { once: true })
    video.currentTime = target
  })
}
