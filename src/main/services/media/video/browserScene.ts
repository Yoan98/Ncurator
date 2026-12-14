import type { Clip } from './recipe'
import type { Transform } from '../../ai/human/tools/videoEditing/toolSchemas'
import { loadImage, loadVideo, seekVideo } from '../engine/browserSdk'
import { sourceTime } from './timeMap'

const clamp = (value: number, min = 0, max = 1): number => Math.max(min, Math.min(max, value))
const lerp = (from: number, to: number, t: number): number => from + (to - from) * t

const mediaFit = (
  sw: number,
  sh: number,
  tw: number,
  th: number,
  mode = 'contain'
): { x: number; y: number; width: number; height: number } => {
  const scale = (mode === 'cover' ? Math.max : Math.min)(tw / sw, th / sh)
  const width = sw * scale
  const height = sh * scale
  return { x: (tw - width) / 2, y: (th - height) / 2, width, height }
}

type Box = NonNullable<Transform['crop']>
type Keys = NonNullable<Transform['keyframes']>
const full = { x: 0, y: 0, width: 1, height: 1 }
function ease(t: number, name?: string) {
  if (name === 'hold') return 0
  if (name === 'ease-in') return t * t
  if (name === 'ease-out') return 1 - (1 - t) ** 2
  return name === 'ease-in-out' ? t * t * (3 - 2 * t) : t
}
function sample<T>(
  keys: { at: number; value: T; ease?: string }[],
  time: number,
  mix: (a: T, b: T, t: number) => T
): T {
  const i = keys.findIndex((k) => k.at > time)
  if (i === -1) return keys[keys.length - 1].value
  if (!i) return keys[0].value
  const a = keys[i - 1],
    b = keys[i]
  return mix(a.value, b.value, ease((time - a.at) / (b.at - a.at), a.ease))
}
function box(keys: Keys | undefined, field: 'crop' | 'placement', time: number, fallback: Box) {
  const points = keys?.flatMap((k) =>
    k[field] ? [{ at: k.at, value: k[field]!, ease: k.ease }] : []
  )
  return points?.length
    ? sample(points, time, (a, b, t) => ({
        x: lerp(a.x, b.x, t),
        y: lerp(a.y, b.y, t),
        width: lerp(a.width, b.width, t),
        height: lerp(a.height, b.height, t)
      }))
    : fallback
}
const surface = (w: number, h: number) => {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return c
}
type Media = HTMLVideoElement | HTMLImageElement
export function createVideoScene(clips: Clip[], offset: number, designWidth: number) {
  let canvas: HTMLCanvasElement, ctx: CanvasRenderingContext2D, resources: Record<string, string>
  const media = new Map<string, Media>()
  const layers = [...clips].sort(
    (a, b) => Number(a.track.slice(1)) - Number(b.track.slice(1)) || a.start - b.start
  )
  async function picture(c: Clip, local: number) {
    const path = c.path!
    let image = media.get(path)
    if (!image) {
      image =
        c.kind === 'image'
          ? await loadImage(resources[path], true)
          : await loadVideo(resources[path], true)
      media.set(path, image)
    }
    if (image instanceof HTMLVideoElement) {
      const time = sourceTime(c, local)
      const at =
        c.reverse && c.freezeAt === undefined ? Math.max(c.sourceRange.start, time - 0.00001) : time
      await seekVideo(image, Math.min(at, Math.max(0, image.duration - 0.0001)))
    }
    const w = image instanceof HTMLVideoElement ? image.videoWidth : image.naturalWidth,
      h = image instanceof HTMLVideoElement ? image.videoHeight : image.naturalHeight
    if (!c.visualEffects?.length) return { image, w, h }
    const layer = surface(w, h),
      g = layer.getContext('2d', { willReadFrequently: true })!
    g.drawImage(image, 0, 0)
    for (const effect of c.visualEffects) {
      if (effect.type === 'chroma_key') {
        const data = g.getImageData(0, 0, w, h),
          rgb = [1, 3, 5].map((i) => parseInt(effect.color.slice(i, i + 2), 16))
        for (let i = 0; i < data.data.length; i += 4) {
          const distance =
            Math.hypot(
              data.data[i] - rgb[0],
              data.data[i + 1] - rgb[1],
              data.data[i + 2] - rgb[2]
            ) /
            (255 * Math.sqrt(3))
          data.data[i + 3] *= clamp(
            (distance - effect.tolerance) / Math.max(0.000001, effect.softness ?? 0)
          )
        }
        g.putImageData(data, 0, 0)
        continue
      }
      const r = effect.type === 'color' ? full : (effect.region ?? full)
      const x = Math.floor(w * r.x),
        y = Math.floor(h * r.y),
        width = Math.max(1, Math.round(w * r.width)),
        height = Math.max(1, Math.round(h * r.height))
      const tmp = surface(width, height),
        t = tmp.getContext('2d')!
      if (effect.type === 'mosaic') {
        const factor = Math.max(1, (effect.blockSize * w) / designWidth)
        tmp.width = Math.max(1, Math.round(width / factor))
        tmp.height = Math.max(1, Math.round(height / factor))
      } else if (effect.type === 'blur')
        t.filter = 'blur(' + (effect.radius * w) / designWidth + 'px)'
      else
        t.filter =
          'brightness(' +
          (1 + (effect.brightness ?? 0)) +
          ') contrast(' +
          (effect.contrast ?? 1) +
          ') saturate(' +
          (effect.saturation ?? 1) +
          ')'
      t.drawImage(layer, x, y, width, height, 0, 0, tmp.width, tmp.height)
      g.save()
      g.imageSmoothingEnabled = effect.type !== 'mosaic'
      g.clearRect(x, y, width, height)
      g.drawImage(tmp, x, y, width, height)
      g.restore()
    }
    return { image: layer, w, h }
  }
  return {
    initialize(context: {
      container: HTMLElement
      resources: Record<string, string>
      canvas: { width: number; height: number }
    }) {
      canvas = surface(context.canvas.width, context.canvas.height)
      ctx = canvas.getContext('2d')!
      resources = context.resources
      context.container.append(canvas)
    },
    async renderAt(seconds: number) {
      const time = seconds + offset
      const w = canvas.width,
        h = canvas.height
      ctx.fillStyle = '#000'
      ctx.fillRect(0, 0, w, h)
      for (const c of layers) {
        const local = time - c.start
        if (local < -0.0000001 || local >= c.duration - 0.0000001) continue
        const clock = Math.max(0, local) + (c.animationOffset ?? 0),
          tr = c.transform
        const value = (v: Transform['rotation'], fallback: number) =>
          Array.isArray(v) ? sample(v, clock, lerp) : (v ?? fallback)
        const style = c.style
        const defaultBox = c.text
          ? (style?.box ?? {
              x: 0.05,
              y: c.kind === 'caption' ? 0.8 : 0.4,
              width: 0.9,
              height: 0.16
            })
          : full
        const pos = box(tr?.keyframes, 'placement', clock, tr?.placement ?? defaultBox)
        ctx.save()
        ctx.globalAlpha = value(tr?.opacity, 1)
        if (c.transition && local < c.transition.duration) {
          const p = clamp(local / c.transition.duration)
          if (c.transition.type === 'dissolve') ctx.globalAlpha *= p
          else {
            ctx.beginPath()
            ctx.rect(c.transition.type === 'wipe-left' ? w * (1 - p) : 0, 0, w * p, h)
            ctx.clip()
          }
        }
        const width = pos.width * w,
          height = pos.height * h
        ctx.translate((pos.x + pos.width / 2) * w, (pos.y + pos.height / 2) * h)
        ctx.rotate((value(tr?.rotation, 0) * Math.PI) / 180)
        ctx.translate(-width / 2, -height / 2)
        ctx.beginPath()
        if (tr?.mask?.shape === 'ellipse')
          ctx.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2)
        else
          ctx.roundRect(
            0,
            0,
            width,
            height,
            tr?.mask?.shape === 'rounded' ? Math.min(width, height) * (tr.mask.radius ?? 0.08) : 0
          )
        ctx.clip()
        if (c.text !== undefined) {
          const size = style?.fontSize ? (style.fontSize * w) / designWidth : h * 0.045
          ctx.font = size + 'px ' + (style?.fontFamily ?? 'NcuratorSceneSans') + ', sans-serif'
          ctx.textAlign = style?.align ?? 'center'
          ctx.textBaseline = 'middle'
          const x = ctx.textAlign === 'center' ? width / 2 : ctx.textAlign === 'left' ? 0 : width
          if (style?.background) {
            ctx.fillStyle = style.background
            ctx.fillRect(0, 0, width, height)
          }
          ctx.fillStyle = style?.color ?? 'white'
          ctx.strokeStyle = style?.strokeColor ?? '#111'
          ctx.lineWidth = ((style?.strokeWidth ?? 1) * w) / designWidth
          const lines = c.text.split('\n')
          lines.forEach((line, i) => {
            const y = height / 2 + (i - (lines.length - 1) / 2) * size * 1.2
            if (style?.strokeWidth !== 0) ctx.strokeText(line, x, y, width)
            ctx.fillText(line, x, y, width)
          })
        } else {
          const { image, w: sw, h: sh } = await picture(c, Math.max(0, local))
          const src = box(tr?.keyframes, 'crop', clock, tr?.crop ?? full)
          const fit = mediaFit(sw * src.width, sh * src.height, width, height, tr?.fit ?? 'contain')
          ctx.drawImage(
            image,
            src.x * sw,
            src.y * sh,
            src.width * sw,
            src.height * sh,
            fit.x,
            fit.y,
            fit.width,
            fit.height
          )
        }
        ctx.restore()
      }
    },
    dispose() {
      for (const m of media.values())
        if (m instanceof HTMLVideoElement) {
          m.pause()
          m.removeAttribute('src')
          m.load()
        }
      media.clear()
      canvas?.remove()
    }
  }
}
