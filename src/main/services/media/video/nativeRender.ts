import path from 'node:path'
import fs from 'node:fs/promises'
import { app } from 'electron'
import { runMediaProcess } from '../MediaProcess'
import { ffmpeg, frameTime } from './mediaInfo'
import { sourceTime, type Clip } from './recipe'

export type PictureSize = { width: number; height: number; fps: number }
function native(c: Clip) {
  const t = c.transform
  return (
    !!c.path &&
    typeof c.rate === 'number' &&
    !c.reverse &&
    !c.transition &&
    !c.visualEffects?.length &&
    !t?.rotation &&
    !t?.keyframes?.length &&
    !t?.mask &&
    !Array.isArray(t?.opacity) &&
    !c.path.toLowerCase().endsWith('.svg') &&
    !c.path.toLowerCase().endsWith('.webm')
  )
}
export async function renderPicture(
  clips: Clip[],
  start: number,
  count: number,
  size: PictureSize,
  designWidth: number,
  output: string,
  dir: string,
  openHost: () => Promise<Record<string, string>>,
  signal?: AbortSignal
) {
  const d = count / size.fps
  if (clips.every(native)) {
    const inputs = [
      '-f',
      'lavfi',
      '-i',
      'color=black:s=' + size.width + 'x' + size.height + ':r=' + size.fps
    ]
    const graph: string[] = []
    let prev = '[0:v]'
    for (const [i, c] of clips.entries()) {
      const at = sourceTime(c, start - c.start)
      const seek = c.kind === 'image' || at === 0 ? 0 : await frameTime(c.path!, at, signal)
      if (c.kind === 'image') inputs.push('-loop', '1', '-framerate', String(size.fps))
      else inputs.push('-ss', String(Math.max(0, seek - 0.000001)))
      inputs.push('-i', c.path!)
      const t = c.transform,
        box = t?.placement ?? { x: 0, y: 0, width: 1, height: 1 }
      const w = Math.max(1, Math.round(size.width * box.width)),
        h = Math.max(1, Math.round(size.height * box.height))
      const chain = ['[' + (i + 1) + ':v:0]format=rgba']
      if (c.freezeAt !== undefined)
        chain.push("select='eq(n,0)'", 'tpad=stop_mode=clone:stop_duration=' + d)
      else if (c.rate !== 1 || at > seek + 0.000001)
        chain.push('setpts=(PTS-STARTPTS-' + Math.max(0, at - seek) + '/TB)/' + c.rate)
      if (t?.crop) {
        const r = t.crop
        chain.push('crop=w=iw*' + r.width + ':h=ih*' + r.height + ':x=iw*' + r.x + ':y=ih*' + r.y)
      }
      const cover = t?.fit === 'cover'
      chain.push(
        'scale=' + w + ':' + h + ':force_original_aspect_ratio=' + (cover ? 'increase' : 'decrease')
      )
      if (cover) chain.push('crop=' + w + ':' + h)
      chain.push('setsar=1', 'fps=' + size.fps + ':start_time=0:round=up', 'format=rgba')
      if (typeof t?.opacity === 'number') chain.push('colorchannelmixer=aa=' + t.opacity)
      graph.push(chain.join(',') + '[layer' + i + ']')
      graph.push(
        prev +
          '[layer' +
          i +
          ']overlay=x=' +
          Math.round(box.x * size.width) +
          '+(' +
          w +
          '-overlay_w)/2:y=' +
          Math.round(box.y * size.height) +
          '+(' +
          h +
          '-overlay_h)/2[v' +
          i +
          ']'
      )
      prev = '[v' + i + ']'
    }
    await ffmpeg(
      [
        ...inputs,
        ...(graph.length ? ['-filter_complex', graph.join(';'), '-map', prev] : ['-map', '0:v']),
        '-an',
        '-frames:v',
        String(count),
        '-c:v',
        'libx264',
        '-crf',
        '18',
        '-threads',
        '2',
        '-pix_fmt',
        'yuv420p',
        '-y',
        output
      ],
      signal
    )
    return
  }
  const resources: Record<string, string> = {}
  const layers = clips.map((c, i) => {
    if (!c.path) return c
    const key = 'media' + i
    resources[key] = c.path
    return { ...c, path: key }
  })
  await fs.copyFile(
    path.join(app.getAppPath(), 'out/main/video-scene.mjs'),
    path.join(dir, 'video-scene.mjs')
  )
  const scene =
    "import {createVideoScene} from './video-scene.mjs';\nconst scene=createVideoScene(" +
    JSON.stringify(layers) +
    ',' +
    start +
    ',' +
    designWidth +
    ');\nexport const {initialize,renderAt,dispose}=scene'
  await fs.writeFile(path.join(dir, 'scene.mjs'), scene)
  const entry = path.join(dir, 'scene.json')
  await fs.writeFile(
    entry,
    JSON.stringify({
      entry: 'scene.mjs',
      canvas: size,
      durationSeconds: (count - 0.000001) / size.fps,
      resources
    })
  )
  await runMediaProcess(
    process.execPath,
    [
      path.join(app.getAppPath(), 'out/main/drawingCli.js'),
      'render',
      '--scene',
      entry,
      '--format',
      'mp4',
      '--out',
      output
    ],
    signal,
    { ...process.env, ...(await openHost()), ELECTRON_RUN_AS_NODE: '1', NCURATOR_VIDEO_CANVAS: '1' }
  )
}
