import path from 'node:path'
import fs from 'node:fs/promises'
import { createCanvas } from '@napi-rs/canvas'
import { app } from 'electron'
import { runMediaProcess } from '../MediaProcess'
import { ffmpeg, frameTime } from './mediaInfo'
import { sourceTime, type Clip } from './recipe'

export type PictureSize = { width: number; height: number; fps: number }
function native(c: Clip) {
  const t = c.transform
  return (
    (!!c.path ||
      (!!c.text &&
        (!Array.isArray(c.text) ||
          c.text.every((run) => !Array.isArray(run.color) && !Array.isArray(run.opacity))))) &&
    typeof c.rate === 'number' &&
    !c.reverse &&
    !c.transition &&
    !c.visualEffects?.length &&
    !t?.flipX &&
    !t?.flipY &&
    !t?.rotation &&
    !t?.keyframes?.length &&
    !t?.mask &&
    !Array.isArray(t?.opacity) &&
    !c.path?.toLowerCase().endsWith('.svg') &&
    !c.path?.toLowerCase().endsWith('.webm')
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
  signal?: AbortSignal
) {
  const d = count / size.fps
  if (clips.every(native)) {
    // Full-frame opaque footage can stay in YUV. Use a black background for gaps,
    // alpha-only projects or a first layer that doesn't fill the canvas.
    const base = clips[0]?.kind === 'video' && !clips[0].transform && /\.mp4$/i.test(clips[0].path!)
    const inputs = base
      ? []
      : ['-f', 'lavfi', '-i', 'color=black:s=' + size.width + 'x' + size.height + ':r=' + size.fps]
    const graph: string[] = []
    let prev = '[0:v]'
    for (const [i, c] of clips.entries()) {
      const index = base ? i : i + 1
      const at = sourceTime(c, start - c.start)
      const background = base && i === 0
      let seek = 0
      if (c.text) {
        // Rasterize static runs once per segment. The FFmpeg overlay repeats the last frame.
        const { text, textBox, registerFont } = await import('./composite')
        await registerFont(path.join(app.getAppPath(), 'out', 'main'))
        const box = c.transform?.placement ?? textBox(c)
        const w = Math.max(1, Math.round(box.width * size.width)),
          h = Math.max(1, Math.round(box.height * size.height))
        const glyphs = createCanvas(w, h)
        text(glyphs.getContext('2d'), c, w, h, 0, size.width / designWidth, size.height)
        const image = path.join(dir, 'caption-' + index + '.png')
        await fs.writeFile(image, await glyphs.encode('png'))
        inputs.push('-i', image)
        const alpha = c.transform?.opacity
        graph.push(
          '[' +
            index +
            ':v]format=rgba' +
            (typeof alpha === 'number' ? ',colorchannelmixer=aa=' + alpha : '') +
            '[layer' +
            i +
            ']'
        )
        graph.push(
          prev +
            '[layer' +
            i +
            ']overlay=x=' +
            Math.round(box.x * size.width) +
            ':y=' +
            Math.round(box.y * size.height) +
            '[v' +
            i +
            ']'
        )
        prev = '[v' + i + ']'
        continue
      }
      if (c.kind !== 'image') {
        seek = at === 0 ? 0 : await frameTime(c.path!, at, signal)
        inputs.push('-ss', String(Math.max(0, seek - 0.000001)))
      }
      inputs.push('-threads', '2', '-i', c.path!)
      const t = c.transform,
        box = t?.placement ?? { x: 0, y: 0, width: 1, height: 1 }
      const w = Math.max(1, Math.round(size.width * box.width)),
        h = Math.max(1, Math.round(size.height * box.height))
      const chain = ['[' + index + ':v:0]' + (background ? 'null' : 'format=rgba')]
      if (c.freezeAt !== undefined)
        chain.push('trim=end_frame=1', 'tpad=stop_mode=clone:stop_duration=' + d)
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
      chain.push('setsar=1')
      if (c.kind !== 'image') chain.push('fps=' + size.fps + ':start_time=0:round=up')
      if (background) {
        chain.push(
          'pad=' + size.width + ':' + size.height + ':(ow-iw)/2:(oh-ih)/2',
          'tpad=stop_mode=clone:stop_duration=' + d
        )
        graph.push(chain.join(',') + '[v0]')
        prev = '[v0]'
        continue
      }
      chain.push('format=rgba')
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
  const job = path.join(dir, 'picture.json')
  await fs.writeFile(job, JSON.stringify({ clips, start, count, size, designWidth, output }))
  await runMediaProcess(
    process.execPath,
    [path.join(app.getAppPath(), 'out', 'main', 'videoCli.js')],
    signal,
    {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      NCURATOR_VIDEO_RENDER: job
    },
    dir
  )
}
