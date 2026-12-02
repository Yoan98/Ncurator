import path from 'node:path'
import fs from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { app } from 'electron'
import type { AiRunContext } from '../../ai/types'
import type { ExportInput } from '../../ai/human/tools/videoEditing/toolSchemas'
import { recipeDuration, endOf, fpsNumber, type Clip, type Project } from './recipe'
import { hashMediaFile } from '../MediaProcess'
import { videoSnapshotTag } from '../MediaOrigin'
import { ffmpeg, probe, frameTime } from './mediaInfo'
import { renderPicture, type PictureSize } from './nativeRender'
import { renderAudio } from './audioRender'
import { getUserDataPath } from '../../../utils/userDataPath'
import { getPartnerAssetsRootDir } from '../../assets/WorkspaceAssetService'
import { ElectronDrawingHost } from '../engine/ElectronDrawingHost'
import { acquireMediaRender } from '../RenderQueue'
import { resolveSafeTextFilePath } from '../../ai/human/tools/textFile/textFileUtils'
import { projectBytes } from './projectIO'
import { validateProject } from './editProject'

const hash = (v: Buffer | string) => createHash('sha256').update(v).digest('hex')
async function cached(
  dir: string,
  identity: object,
  ext: string,
  produce: (output: string) => Promise<void>
) {
  const file = path.join(dir, hash(JSON.stringify([2, app.getVersion(), identity])) + ext)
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
  openHost: () => Promise<Record<string, string>>,
  signal?: AbortSignal
) {
  const first = Math.round(start * size.fps),
    last = Math.round(end * size.fps)
  if (last <= first) throw Error('Output interval shorter than one frame')
  const visible = p.clips
    .filter((c) => c.track.startsWith('V'))
    .sort((a, b) => Number(a.track.slice(1)) - Number(b.track.slice(1)) || a.start - b.start)
  const edges = new Set([first, last])
  for (const c of visible)
    for (const time of [c.start, endOf(c)]) {
      const frame = Math.round(time * size.fps)
      if (frame > first && frame < last) edges.add(frame)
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
      const key = clips.map((c) => ({ ...c, start: c.start - offset }))
      parts.push(
        await cached(
          cache,
          { picture: key, count, size, design: p.canvas },
          '.mp4',
          async (file) => {
            await renderPicture(
              clips,
              offset,
              count,
              size,
              p.canvas.width,
              file,
              work,
              openHost,
              signal
            )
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
          c.text +
          '\n'
      )
      .join('\n')
  )
}
export async function exportProject(ctx: AiRunContext, p: Project | undefined, a: ExportInput) {
  const root = getPartnerAssetsRootDir(ctx.partnerId)
  await fs.mkdir(root, { recursive: true })
  const work = await fs.mkdtemp(path.join(root, 'render-')),
    cache = path.join(getUserDataPath(), 'preview-cache', 'video-edit')
  const release = await acquireMediaRender(ctx.abortSignal).catch(async (e) => {
    await fs.rm(work, { recursive: true, force: true })
    throw e
  })
  const host = new ElectronDrawingHost()
  let environment: Promise<Record<string, string>> | undefined
  const openHost = () => (environment ??= host.open())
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
      const frames = [] as { time: number; path: string }[],
        published: string[] = []
      try {
        for (let i = 0; i < a.times.length; i++) {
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
                  openHost,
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
            time: actual,
            path: path.join(directory, i + '-' + actual.toFixed(3) + '.png')
          })
        }
        for (const [i, f] of frames.entries()) {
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
    const snapshotId = a.kind === 'video' ? randomUUID() : undefined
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
    const ext = path.extname(out).toLowerCase(),
      temp = path.join(work, 'output' + ext)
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
        audio = await cached(cache, { tracks, master: p.master, duration }, '.wav', (file) =>
          renderAudio(p, file, work, ctx.abortSignal)
        )
      }
      const sound = audio ? ['-ss', String(start), '-i', audio] : []
      if (a.kind === 'audio')
        await ffmpeg(
          [
            ...sound,
            '-t',
            String(end - start),
            '-c:a',
            ext === '.wav' ? 'pcm_s24le' : 'aac',
            '-y',
            temp
          ],
          ctx.abortSignal
        )
      else {
        const scale =
          a.quality === 'preview'
            ? Math.min(1, 1280 / Math.max(p.canvas.width, p.canvas.height))
            : 1
        const size =
          a.size ??
          (scale === 1
            ? p.canvas
            : {
                width: Math.max(2, Math.round((p.canvas.width * scale) / 2) * 2),
                height: Math.max(2, Math.round((p.canvas.height * scale) / 2) * 2)
              })
        if (
          size.width % 2 ||
          size.height % 2 ||
          Math.abs(size.width - (size.height * p.canvas.width) / p.canvas.height) > 2
        )
          throw Error('Video size must be even and match canvas aspect ratio')
        const fps = fpsNumber(a.fps ?? p.canvas.fps)
        const list = await movie(
          p,
          start,
          end,
          { ...size, fps },
          cache,
          work,
          openHost,
          ctx.abortSignal
        )
        await ffmpeg(
          [
            '-f',
            'concat',
            '-safe',
            '0',
            '-i',
            list,
            ...sound,
            '-map',
            '0:v',
            ...(audio ? ['-map', '1:a', '-c:a', ext === '.mp4' ? 'aac' : 'libopus'] : ['-an']),
            '-c:v',
            ext === '.mp4' ? 'copy' : 'libvpx-vp9',
            '-metadata',
            'comment=' + videoSnapshotTag + snapshotId,
            '-t',
            String(end - start),
            '-y',
            temp
          ],
          ctx.abortSignal
        )
      }
      await probe(temp, ctx.abortSignal)
    }
    ctx.checkCancelled()

    if (a.kind === 'video') {
      const state = { ...p, clips: p.clips.map((c) => ({ ...c })) }
      const snapshotRoot = path.join(root, 'video-snapshots')
      await fs.mkdir(snapshotRoot, { recursive: true })
      const sha256 = await hashMediaFile(temp, ctx.abortSignal)
      const snap = path.join(snapshotRoot, snapshotId + '.json'),
        meta = { projectPath: a.editPath, snapshotPath: snap, start, sha256 }
      await fs.writeFile(snap, projectBytes(state, snap))
      let sidecar = false
      try {
        await fs.writeFile(snap + '.review.json', JSON.stringify(meta))
        await fs.mkdir(path.dirname(out), { recursive: true })
        await fs.writeFile(
          out + '.origin.json',
          JSON.stringify({
            outputPath: out,
            sha256,
            editPath: snap
          }),
          { flag: 'wx' }
        )
        sidecar = true
        await ctx.writeFileChange({
          sourcePath: out,
          encodedFile: temp,
          capability: 'video',
          created: true,
          mediaOrigin: { editPath: snap }
        })
      } catch (e) {
        await Promise.all(
          [snap, snap + '.review.json', ...(sidecar ? [out + '.origin.json'] : [])].map((f) =>
            fs.rm(f, { force: true })
          )
        )
        throw e
      }
    } else if (a.kind === 'audio')
      await ctx.writeFileChange({
        sourcePath: out,
        encodedFile: temp,
        capability: 'video',
        created: true
      })
    else
      await ctx.writeFileChange({
        sourcePath: out,
        buffer: await fs.readFile(temp),
        capability: 'text_file',
        created: true
      })
    return {}
  } finally {
    host.close()
    release()
    await fs.rm(work, { recursive: true, force: true })
  }
}
