import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import fs from 'node:fs/promises'
import {
  createCanvas,
  GlobalFonts,
  loadImage,
  type Canvas,
  type Image,
  type SKRSContext2D
} from '@napi-rs/canvas'
import type { Transform } from './schema'
import { sourceTime, type Clip } from './recipe'
import type { PictureSize } from './nativeRender'
import { videoFrames } from './videoFrames'
import { mediaBinaries } from '../MediaProcess'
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

function applyEffects(c: Clip, image: Canvas | Image, clock: number, designWidth: number) {
  if (!c.visualEffects?.length) return image
  const w = image.width,
    h = image.height
  const layer = createCanvas(w, h),
    g = layer.getContext('2d')
  g.drawImage(image, 0, 0)
  for (const { effect, range } of c.visualEffects ?? []) {
    if (effect.type === 'lut' || (range && (clock < range.start || clock >= range.end))) continue
    if (effect.type === 'chroma_key') {
      const data = g.getImageData(0, 0, w, h),
        rgb = [1, 3, 5].map((i) => parseInt(effect.color.slice(i, i + 2), 16))
      for (let i = 0; i < data.data.length; i += 4) {
        const distance =
          Math.hypot(data.data[i] - rgb[0], data.data[i + 1] - rgb[1], data.data[i + 2] - rgb[2]) /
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
    const tmp = createCanvas(width, height),
      t = tmp.getContext('2d')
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

  return layer
}

function colorAt(a: string, b: string, t: number) {
  const channels = (s: string) => [1, 3, 5, 7].map((i) => parseInt(s.slice(i, i + 2) || 'ff', 16))
  const target = channels(b)
  return (
    '#' +
    channels(a)
      .map((v, i) =>
        Math.round(lerp(v, target[i], t))
          .toString(16)
          .padStart(2, '0')
      )
      .join('')
  )
}
export function textBox(c: Clip) {
  return c.style?.box ?? { x: 0.05, y: c.kind === 'caption' ? 0.8 : 0.4, width: 0.9, height: 0.16 }
}
let fontReady = false
export async function registerFont(mainDir: string) {
  if (fontReady) return
  fontReady = !!GlobalFonts.register(
    await fs.readFile(path.join(mainDir, 'scene-sans.otf')),
    'NcuratorSceneSans'
  )
  if (!fontReady) throw Error('Could not load bundled font')
}
export function text(
  ctx: SKRSContext2D,
  c: Clip,
  width: number,
  height: number,
  clock: number,
  scale: number,
  screenHeight: number
) {
  const s = c.style
  const size = s?.fontSize ? s.fontSize * scale : screenHeight * 0.045
  ctx.font =
    size + 'px "' + (s?.fontFamily ?? 'NcuratorSceneSans') + '", NcuratorSceneSans, sans-serif'
  ctx.textBaseline = 'middle'
  if (s?.background) {
    ctx.fillStyle = s.background
    ctx.fillRect(0, 0, width, height)
  }
  ctx.lineWidth = (s?.strokeWidth ?? 1) * scale
  ctx.strokeStyle = s?.strokeColor ?? '#111111'
  const runs = Array.isArray(c.text) ? c.text : [{ text: c.text! }]
  const lines: (typeof runs)[] = [[]]
  for (const run of runs) {
    for (const [i, word] of run.text.split('\n').entries()) {
      if (i) lines.push([])
      lines.at(-1)!.push({ ...run, text: word })
    }
  }
  for (const [i, line] of lines.entries()) {
    const span = line.reduce((w, r) => w + ctx.measureText(r.text).width, 0)
    const ratio = Math.min(1, width / Math.max(1, span))
    const x =
      s?.align === 'left'
        ? 0
        : s?.align === 'right'
          ? width - span * ratio
          : (width - span * ratio) / 2
    ctx.save()
    ctx.translate(x, height / 2 + (i - (lines.length - 1) / 2) * size * 1.2)
    ctx.scale(ratio, 1)
    for (const r of line) {
      ctx.save()
      ctx.fillStyle = Array.isArray(r.color)
        ? sample(r.color, clock, colorAt)
        : (r.color ?? s?.color ?? '#ffffff')
      ctx.globalAlpha *= Array.isArray(r.opacity)
        ? sample(r.opacity, clock, lerp)
        : (r.opacity ?? 1)
      if (s?.strokeWidth !== 0) ctx.strokeText(r.text, 0, 0)
      ctx.fillText(r.text, 0, 0)
      ctx.restore()
      ctx.translate(ctx.measureText(r.text).width, 0)
    }
    ctx.restore()
  }
}
type Job = {
  clips: Clip[]
  start: number
  count: number
  size: PictureSize
  designWidth: number
  output: string
}
async function source(pathname: string, times: number[], still: boolean, filter = '') {
  if (still && !filter) {
    const image = await loadImage(await fs.readFile(pathname))
    return { next: async () => ({ value: image }), close: async () => {} }
  }
  const frames = videoFrames(pathname, times, filter)
  return { next: () => frames.next(), close: () => frames.return(undefined) }
}
async function layer(c: Clip, job: Job, index: number) {
  const {
    size: { width: w, height: h, fps },
    start,
    count,
    designWidth
  } = job
  const tr = c.transform,
    mask = tr?.mask
  const local = Array.from({ length: count }, (_, i) => Math.max(0, start + i / fps - c.start))
  const times = local.map((t) =>
    Math.max(
      c.sourceRange.start,
      sourceTime(c, t) - (c.reverse && c.freezeAt === undefined ? 0.00001 : 0)
    )
  )
  const filters: string[] = []
  for (const [i, { effect, range }] of (c.visualEffects ?? []).entries()) {
    if (effect.type !== 'lut') continue
    const ext = path.extname(effect.path).toLowerCase()
    if (!['.cube', '.3dl', '.dat', '.m3d', '.csp'].includes(ext))
      throw Error('Invalid LUT extension')
    const name = 'lut-' + index + '-' + i + ext
    await fs.copyFile(effect.path, name)
    if (!range || (local[0] >= range.start && local[0] < range.end))
      filters.push('lut3d=file=' + name)
  }
  const media = c.path
    ? await source(c.path, times, c.kind === 'image', filters.join(','))
    : undefined
  const external =
    mask && 'path' in mask
      ? await source(
          mask.path,
          local.map((t) => t + (c.animationOffset ?? 0)),
          !/\.(webm|mp4|mov|mkv|avi|m4v)$/i.test(mask.path)
        )
      : undefined
  return {
    close: () => Promise.all([media?.close(), external?.close()]),
    async draw(ctx: SKRSContext2D, i: number) {
      const time = local[i],
        clock = time + (c.animationOffset ?? 0)
      const v = (key: Transform['rotation'], fallback: number) =>
        Array.isArray(key) ? sample(key, clock, lerp) : (key ?? fallback)
      const fallback = c.text ? textBox(c) : full
      const pos = box(tr?.keyframes, 'placement', clock, tr?.placement ?? fallback)
      const width = pos.width * w,
        height = pos.height * h
      ctx.save()
      ctx.globalAlpha = v(tr?.opacity, 1)
      if (c.transition && time < c.transition.duration) {
        const p = clamp(time / c.transition.duration)
        if (c.transition.type === 'dissolve') ctx.globalAlpha *= p
        else {
          ctx.beginPath()
          ctx.rect(c.transition.type === 'wipe-left' ? w * (1 - p) : 0, 0, w * p, h)
          ctx.clip()
        }
      }
      ctx.translate((pos.x + pos.width / 2) * w, (pos.y + pos.height / 2) * h)
      ctx.rotate((v(tr?.rotation, 0) * Math.PI) / 180)
      ctx.scale(tr?.flipX ? -1 : 1, tr?.flipY ? -1 : 1)
      ctx.translate(-width / 2, -height / 2)
      ctx.beginPath()
      if (mask && 'shape' in mask && mask.shape === 'ellipse')
        ctx.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2)
      else if (mask && 'shape' in mask && mask.shape === 'rounded')
        ctx.roundRect(0, 0, width, height, Math.min(width, height) * (mask.radius ?? 0.08))
      else ctx.rect(0, 0, width, height)
      ctx.clip()
      if (media) {
        const frame = (await media.next()).value
        if (!frame) throw Error('Missing frame in ' + c.id)
        let image = applyEffects(c, frame, time, designWidth)
        const sw = image.width,
          sh = image.height
        if (external) {
          const alpha = (await external.next()).value
          if (!alpha) throw Error('Missing mask in ' + c.id)
          const masked = createCanvas(sw, sh),
            g = masked.getContext('2d')
          g.drawImage(image, 0, 0)
          g.globalCompositeOperation = 'destination-in'
          g.drawImage(alpha, 0, 0, sw, sh)
          image = masked
        }
        const src = box(tr?.keyframes, 'crop', clock, tr?.crop ?? full)
        const fit = mediaFit(sw * src.width, sh * src.height, width, height, tr?.fit)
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
      } else text(ctx, c, width, height, clock, w / designWidth, h)
      ctx.restore()
    }
  }
}
export async function renderComposite(file: string) {
  const job: Job = JSON.parse(await fs.readFile(file, 'utf8'))
  const { width, height, fps } = job.size
  await registerFont(path.dirname(process.argv[1]))
  const canvas = createCanvas(width, height),
    ctx = canvas.getContext('2d')
  const layers = await Promise.all(job.clips.map((c, i) => layer(c, job, i)))
  const encoder = spawn(
    mediaBinaries().ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-f',
      'rawvideo',
      '-pixel_format',
      'rgba',
      '-video_size',
      width + 'x' + height,
      '-framerate',
      String(fps),
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libx264',
      '-crf',
      '18',
      '-threads',
      '2',
      '-pix_fmt',
      'yuv420p',
      '-y',
      job.output
    ],
    { windowsHide: true }
  )
  let errors = ''
  encoder.stderr.on('data', (b) => {
    errors = (errors + String(b)).slice(-1500)
  })
  const done = once(encoder, 'close').then(([code]) => {
    if (code !== 0) throw Error('Video encode failed ' + errors)
  })
  void done.catch(() => {})
  encoder.stdin.on('error', () => {})
  try {
    for (let i = 0; i < job.count; i++) {
      ctx.fillStyle = '#000000'
      ctx.fillRect(0, 0, width, height)
      for (const item of layers) await item.draw(ctx, i)
      await new Promise<void>((resolve, reject) =>
        encoder.stdin.write(canvas.data(), (error) => (error ? reject(error) : resolve()))
      )
    }
    encoder.stdin.end()
    await done
  } finally {
    if (encoder.exitCode === null) encoder.kill()
    await Promise.all(layers.map((l) => l.close()))
  }
}
