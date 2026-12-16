import path from 'node:path'
import fs from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { app } from 'electron'
import type { AiRunContext } from '../../ai/types'
import type { ExportInput } from './schema'
import { recipeDuration, endOf, fpsNumber, type Clip, type Project } from './recipe'
import { hashMediaFile } from '../MediaProcess'
import { saveVideoExportSource } from './projectIO'
import { analyseAudio, ffmpeg, probe, frameTime } from './mediaInfo'
import { renderPicture, type PictureSize } from './nativeRender'
import { renderAudio } from './audioRender'
import { getUserDataPath } from '../../../utils/userDataPath'
import { getPartnerAssetsRootDir } from '../../assets/WorkspaceAssetService'
import { acquireMediaRender } from '../RenderQueue'
import { resolveSafeTextFilePath } from '../../ai/human/tools/textFile/textFileUtils'
import { plainText } from './recipe'
import { validateProject } from './editProject'

const hash = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')
async function cached(
  dir: string,
  identity: object,
  ext: string,
  produce: (output: string) => Promise<void>
) {
  const file = path.join(dir, hash(JSON.stringify([3, app.getVersion(), identity])) + ext)
  if (
    await fs.stat(file).then(
      (s) => s.size > 0,
      () => false
    )
  )
    return file
  const tmp = file + '.' + randomUUID() + ext
  try {
    await produce(tmp)
    await fs.rename(tmp, file)
  } finally {
    await fs.rm(tmp, { force: true })
  }
  return file
}
function visualClip(c: Clip): Clip {
  const picture = { ...c }
  for (const field of [
    'mix',
    'includeAudio',
    'audioEffects',
    'hasAudio',
    'mixOffset',
    'fadeDuration',
    'preservePitch',
    'followRate',
    'followId',
    'loopOffset'
  ] as const)
    delete picture[field]
  return picture
}
async function movie(
  p: Project,
  start: number,
  end: number,
  size: PictureSize,
  cache: string,
  work: string,
  signal?: AbortSignal,
  progress?: (message: string) => void
) {
  const first = Math.round(start * size.fps),
    last = Math.round(end * size.fps)
  if (last <= first) throw Error('Output interval shorter than one frame')
  const visible = p.clips
    .map((c) => {
      const track = p.tracks?.[c.track]
      const effects = track?.visualEffects?.map((e) => ({
        ...e,
        range: e.range ? { start: e.range.start - c.start, end: e.range.end - c.start } : undefined
      }))
      return {
        ...c,
        style: c.text ? { ...track?.style, ...c.style } : c.style,
        visualEffects: [...(c.visualEffects ?? []), ...(effects ?? [])]
      }
    })
    .filter((c) => c.track.startsWith('V'))
    .sort((a, b) => Number(a.track.slice(1)) - Number(b.track.slice(1)) || a.start - b.start)
  const byId = new Map(visible.map((c) => [c.id, c]))
  for (const c of visible) {
    if (!c.transition || c.transition.ripple) continue
    const left = byId.get(c.transition.fromId)
    if (!left) throw Error('Missing transition source')
    const extra = c.transition.duration
    if (left.kind === 'video' && left.freezeAt === undefined) {
      const head = left.reverse
      const rate =
        typeof left.rate === 'number' ? left.rate : (head ? left.rate[0] : left.rate.at(-1)!).rate
      left.sourceRange = { ...left.sourceRange }
      if (head) left.sourceRange.start -= extra * rate
      else left.sourceRange.end += extra * rate
      if (left.sourceRange.start < -1e-7 || left.sourceRange.end > left.mediaDuration! + 1e-7)
        throw Error('Insufficient transition handles for ' + left.id)
    }
    left.duration += extra
  }
  const edges = new Set([first, last])
  for (const c of visible)
    for (const { range } of c.visualEffects)
      if (range)
        for (const t of [range.start, range.end]) {
          const n = Math.round((c.start + t) * size.fps)
          if (n > first && n < last) edges.add(n)
        }
  for (const c of visible)
    for (const time of [c.start, endOf(c)]) {
      const frame = Math.round(time * size.fps)
      if (frame > first && frame < last) edges.add(frame)
    }
  const auxiliary = new Map<string, string>()
  // A mask or LUT only affects cache entries for the shots using it.
  const assetHash = async (file: string) => {
    const digest = auxiliary.get(file) ?? (await hashMediaFile(file, signal))
    auxiliary.set(file, digest)
    return digest
  }
  const parts: string[] = []
  const cuts = [...edges].sort((a, b) => a - b),
    stride = Math.max(1, Math.floor(size.fps * 8))
  for (let i = 0; i < cuts.length - 1; i++)
    for (let frame = cuts[i]; frame < cuts[i + 1]; frame += stride) {
      const count = Math.min(stride, cuts[i + 1] - frame),
        offset = frame / size.fps
      const clips = visible
        .filter(
          (c) =>
            Math.round(c.start * size.fps) < frame + count &&
            Math.round(endOf(c) * size.fps) > frame
        )
        .map(visualClip)
      progress?.('渲染画面 ' + Math.round((100 * (frame - first)) / (last - first)) + '%')
      const key = clips.map((c) => ({ ...c, start: c.start - offset }))
      const dependencies = new Set<string>()
      for (const clip of clips) {
        const mask = clip.transform?.mask
        if (mask && 'path' in mask) dependencies.add(mask.path)
        for (const { effect } of clip.visualEffects ?? [])
          if (effect.type === 'lut') dependencies.add(effect.path)
      }
      const hashes: string[] = []
      for (const file of dependencies) hashes.push(await assetHash(file))
      parts.push(
        await cached(
          cache,
          { picture: key, count, size, design: p.canvas, auxiliary: hashes },
          '.mp4',
          async (file) => {
            await renderPicture(clips, offset, count, size, p.canvas.width, file, work, signal)
          }
        )
      )
    }
  const concat = path.join(work, 'concat.txt')
  await fs.writeFile(
    concat,
    parts.map((f) => "file '" + f.replaceAll("'", "'\\''") + "'").join('\n')
  )
  return concat
}
async function pruneRenderCache(dir: string) {
  const files = await Promise.all(
    (await fs.readdir(dir)).map(async (name) => {
      const file = path.join(dir, name)
      const stat = await fs.stat(file)
      return { file, bytes: stat.size, time: stat.mtimeMs }
    })
  )
  let total = 0
  for (const entry of files.sort((a, b) => b.time - a.time)) {
    total += entry.bytes
    if (total > 1024 ** 3 || entry.time < Date.now() - 30 * 86400000)
      await fs.rm(entry.file, { force: true })
  }
}
export function subtitles(p: Project, track: string, start: number, end: number, vtt: boolean) {
  const stamp = (sec: number) => {
    const ms = Math.round(sec * 1000)
    return (
      [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
        .map((n) => String(n).padStart(2, '0'))
        .join(':') +
      (vtt ? '.' : ',') +
      String(ms % 1000).padStart(3, '0')
    )
  }
  const clips = p.clips
    .filter((c) => c.kind === 'caption' && c.track === track && c.start < end && endOf(c) > start)
    .sort((a, b) => a.start - b.start)
  if (!clips.length) throw Error('No captions in selected track and range')
  return (
    (vtt ? 'WEBVTT\n\n' : '') +
    clips
      .map(
        (c, i) =>
          i +
          1 +
          '\n' +
          stamp(Math.max(0, c.start - start)) +
          ' --> ' +
          stamp(Math.min(end, endOf(c)) - start) +
          '\n' +
          plainText(c) +
          '\n'
      )
      .join('\n')
  )
}

async function encodeMedia(
  output: string,
  pictureList: string | undefined,
  audio: string | undefined,
  start: number,
  end: number,
  ceiling: number | null | undefined,
  signal?: AbortSignal,
  progress?: (message: string) => void
) {
  const ext = path.extname(output)
  const codec = ext === '.wav' ? 'pcm_s24le' : ext === '.webm' ? 'libopus' : 'aac'
  const sound = audio ? ['-ss', String(start), '-i', audio] : []
  const video = pictureList ? ['-f', 'concat', '-safe', '0', '-i', pictureList] : []
  let gain = 0
  for (let attempt = 0; ; attempt++) {
    // 重试从无损混音重编音频。MP4 直接复用分段缓存，WebM 复用首次编码的 VP9 画面及时间戳。
    const reusePicture = ext === '.webm' && attempt > 0
    const target = reusePicture ? output + '.corrected' + ext : output
    await ffmpeg(
      [
        ...(reusePicture ? ['-copyts', '-i', output] : video),
        ...sound,
        ...(pictureList
          ? ['-map', '0:v:0', '-c:v', reusePicture || ext === '.mp4' ? 'copy' : 'libvpx-vp9']
          : []),
        ...(audio ? ['-map', pictureList ? '1:a:0' : '0:a:0', '-c:a', codec] : ['-an']),
        ...(attempt ? ['-af', 'asetpts=PTS-STARTPTS,volume=' + gain + 'dB'] : []),
        '-t',
        String(end - start),
        '-y',
        target
      ],
      signal
    )
    if (!audio || ceiling == null) return target
    progress?.('校验音频真峰值')
    const { peakDbtp } = await analyseAudio(target, signal)
    if (peakDbtp === undefined || peakDbtp <= ceiling) return target
    if (attempt >= 3)
      throw Error('Encoded true peak ' + peakDbtp.toFixed(3) + ' dBTP exceeds ' + ceiling + ' dBTP')
    // 有损编码后峰值不会随增益等量移动，按实测超量衰减并逐次留出少量余量。
    gain -= peakDbtp - ceiling + 0.1 * 2 ** attempt
    progress?.('修正音频真峰值')
  }
}

export async function exportProject(
  ctx: AiRunContext,
  p: Project | undefined,
  a: ExportInput,
  progress?: (message: string) => void
) {
  const root = getPartnerAssetsRootDir(ctx.partnerId)
  await fs.mkdir(root, { recursive: true })
  const work = await fs.mkdtemp(path.join(root, 'render-')),
    cache = path.join(getUserDataPath(), 'preview-cache', 'video-edit')
  const release = await acquireMediaRender(ctx.abortSignal).catch(async (e) => {
    await fs.rm(work, { recursive: true, force: true })
    throw e
  })
  try {
    await fs.mkdir(cache, { recursive: true })
    await pruneRenderCache(cache)
    if (p) {
      validateProject(p)
      const files = new Map<string, string>()
      for (const c of p.clips)
        if (c.path) {
          const actual = files.get(c.path) ?? (await hashMediaFile(c.path, ctx.abortSignal))
          files.set(c.path, actual)
          if (c.fingerprint !== actual) throw Error('Source has changed: ' + c.path)
        }
    }
    if (a.kind === 'frames') {
      if (!path.isAbsolute(a.outputDir) || (a.sourcePath && !path.isAbsolute(a.sourcePath)))
        throw Error('Expected absolute frame paths')
      const directory = path.dirname(
        await resolveSafeTextFilePath({
          sourcePath: path.join(a.outputDir, 'frame.png'),
          allowMissing: true
        })
      )
      await fs.mkdir(directory, { recursive: true })
      const frames = [] as { timeSeconds: number; path: string }[],
        published: string[] = []
      try {
        for (let i = 0; i < a.times.length; i++) {
          progress?.('取帧 ' + (i + 1) + '/' + a.times.length)
          const t = a.times[i],
            fps = p ? fpsNumber(p.canvas.fps) : 0
          if (p && t >= recipeDuration(p)) throw Error('Frame time outside project')
          const actual = p
            ? Math.floor(t * fps + 1e-8) / fps
            : await frameTime(a.sourcePath!, t, ctx.abortSignal)
          const tmp = path.join(work, i + '.png')
          const input = p
            ? [
                '-f',
                'concat',
                '-safe',
                '0',
                '-i',
                await movie(
                  p,
                  actual,
                  actual + 1 / fps,
                  {
                    width: Math.ceil(p.canvas.width / 2) * 2,
                    height: Math.ceil(p.canvas.height / 2) * 2,
                    fps
                  },
                  cache,
                  work,
                  ctx.abortSignal
                )
              ]
            : ['-ss', String(Math.max(0, actual - 0.000001)), '-i', a.sourcePath!]
          await ffmpeg(
            [
              ...input,
              ...(p && (p.canvas.width % 2 || p.canvas.height % 2)
                ? ['-vf', 'scale=' + p.canvas.width + ':' + p.canvas.height]
                : []),
              '-frames:v',
              '1',
              '-y',
              tmp
            ],
            ctx.abortSignal
          )
          frames.push({
            timeSeconds: actual,
            path: path.join(directory, i + '-' + actual.toFixed(3) + '.png')
          })
        }
        for (const [i, f] of frames.entries()) {
          ctx.abortSignal?.throwIfAborted()
          ctx.checkCancelled()
          await fs.copyFile(path.join(work, i + '.png'), f.path, fs.constants.COPYFILE_EXCL)
          published.push(f.path)
        }
      } catch (e) {
        await Promise.all(published.map((file) => fs.rm(file, { force: true })))
        throw e
      }
      return { frames }
    }
    if (!p) throw Error('Missing project')
    const duration = recipeDuration(p)
    let start = a.range?.start ?? 0,
      end = a.range?.end ?? duration
    if (start >= end || end > duration + 0.000001) throw Error('Output range exceeds project')
    if (a.kind === 'video') {
      const fps = fpsNumber(a.fps ?? p.canvas.fps)
      start = Math.round(start * fps) / fps
      end = Math.round(end * fps) / fps
      if (end <= start) throw Error('Output interval shorter than one frame')
    }
    const out = await resolveSafeTextFilePath({ sourcePath: a.outputPath, allowMissing: true })
    if (!path.isAbsolute(a.outputPath)) throw Error('outputPath must be absolute')
    if (
      await fs.stat(out).then(
        () => true,
        () => false
      )
    )
      throw Error('Output already exists: ' + out)
    const ext = path.extname(out).toLowerCase()
    let temp = path.join(work, 'output' + ext)
    if (a.kind === 'subtitles') {
      if (!['.srt', '.vtt'].includes(ext)) throw Error('Choose .srt or .vtt')
      await fs.writeFile(temp, subtitles(p, a.track, start, end, ext === '.vtt'))
    } else {
      if (!(a.kind === 'video' ? ['.mp4', '.webm'] : ['.wav', '.m4a']).includes(ext))
        throw Error('Unsupported output format ' + ext)
      const audible = p.clips.filter(
        (c) => c.hasAudio && c.includeAudio !== false && c.freezeAt === undefined
      )
      let audio: string | undefined
      if (audible.length || a.kind === 'audio') {
        const tracks = audible.map((c) => ({
          id: c.id,
          audioStream: c.audioStream,
          track: c.track,
          fingerprint: c.fingerprint,
          start: c.start,
          duration: c.duration,
          sourceRange: c.sourceRange,
          rate: c.rate,
          reverse: c.reverse,
          preservePitch: c.preservePitch,
          mix: c.mix,
          mixOffset: c.mixOffset,
          loopOffset: c.loopOffset,
          fadeDuration: c.fadeDuration,
          effects: c.audioEffects
        }))
        progress?.('混合音轨')
        audio = await cached(
          cache,
          {
            tracks,
            master: p.master,
            duration,
            settings: Object.entries(p.tracks ?? {})
              .filter(([, t]) => t.mix || t.audioEffects)
              .map(([track, t]) => [track, t.mix, t.audioEffects])
          },
          '.wav',
          (file) => renderAudio(p, file, work, ctx.abortSignal)
        )
      }
      let pictureList: string | undefined
      if (a.kind === 'video') {
        const requested = a.size ?? {
          width: Math.ceil(p.canvas.width / 2) * 2,
          height: Math.ceil(p.canvas.height / 2) * 2
        }
        if (
          a.size &&
          (requested.width % 2 ||
            requested.height % 2 ||
            Math.abs(requested.width - (requested.height * p.canvas.width) / p.canvas.height) > 2)
        )
          throw Error('Video size must be even and match canvas aspect ratio')
        const scale =
          a.quality === 'preview'
            ? Math.min(
                1,
                1280 / Math.max(requested.width, requested.height),
                p.canvas.width / requested.width,
                p.canvas.height / requested.height
              )
            : 1
        const size =
          scale === 1
            ? requested
            : {
                width: Math.max(2, Math.round((requested.width * scale) / 2) * 2),
                height: Math.max(2, Math.round((requested.height * scale) / 2) * 2)
              }
        const fps = fpsNumber(a.fps ?? p.canvas.fps)
        pictureList = await movie(
          p,
          start,
          end,
          { width: size.width, height: size.height, fps },
          cache,
          work,
          ctx.abortSignal,
          progress
        )
        progress?.('封装成片')
      }
      temp = await encodeMedia(
        temp,
        pictureList,
        audio,
        start,
        end,
        p.master?.ceilingDbtp,
        ctx.abortSignal,
        progress
      )
      const encoded = await probe(temp, ctx.abortSignal)
      if (
        !encoded.streams.some((s) => s.codec_type === a.kind) ||
        !(Number(encoded.format.duration) > 0)
      )
        throw Error('Missing or empty ' + a.kind + ' stream')
      if (a.kind === 'video' && audio && !encoded.streams.some((s) => s.codec_type === 'audio'))
        throw Error('Missing encoded audio')
    }
    ctx.abortSignal?.throwIfAborted()
    ctx.checkCancelled()

    if (a.kind === 'video' || a.kind === 'audio') {
      await ctx.writeFileChange({
        sourcePath: out,
        encodedFile: temp,
        capability: 'video',
        created: true
      })
      if (a.kind === 'video') {
        await saveVideoExportSource(out, ctx.partnerId, { projectPath: a.editPath, start }).catch(
          (error) => console.warn('[VIDEO] Could not save export source', error)
        )
      }
    } else {
      await ctx.writeFileChange({
        sourcePath: out,
        buffer: await fs.readFile(temp),
        capability: 'text_file',
        created: true
      })
    }
    return { outputPath: out }
  } finally {
    release()
    await fs.rm(work, { recursive: true, force: true })
  }
}
