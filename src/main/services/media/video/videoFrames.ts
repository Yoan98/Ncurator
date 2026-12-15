import { spawn } from 'node:child_process'
import { createCanvas, ImageData, type Canvas } from '@napi-rs/canvas'
import { mediaBinaries, runMediaProcess } from '../MediaProcess'
import { inspectMedia } from './mediaInfo'

// Each decoder runs inside the compositor's process group. A cancelled render
// kills the entire group. Read one exact RGBA frame at a time with backpressure.
async function* decode(
  file: string,
  width: number,
  height: number,
  first: number,
  count: number,
  filter: string,
  codec?: string
) {
  const bytes = width * height * 4
  const decoder = spawn(
    mediaBinaries().ffmpeg,
    [
      '-nostdin',
      '-v',
      'error',
      '-threads',
      '2',
      '-ss',
      String(Math.max(0, first - 0.000001)),
      ...(codec === 'vp9' ? ['-c:v', 'libvpx-vp9'] : codec === 'vp8' ? ['-c:v', 'libvpx'] : []),
      '-i',
      file,
      '-map',
      '0:v:0',
      '-an',
      ...(filter ? ['-vf', filter] : []),
      '-frames:v',
      String(count),
      '-fps_mode',
      'passthrough',
      '-threads',
      '1',
      '-pix_fmt',
      'rgba',
      '-f',
      'rawvideo',
      'pipe:1'
    ],
    { windowsHide: true }
  )
  let errors = ''
  decoder.stderr.on('data', (b) => {
    errors = (errors + String(b)).slice(-1500)
  })
  const done = new Promise<number | null>((resolve) => {
    decoder.on('error', (e) => {
      errors = e.message
      resolve(1)
    })
    decoder.once('close', resolve)
  })
  try {
    let data = Buffer.allocUnsafe(bytes),
      n = 0
    for await (const chunk of decoder.stdout) {
      const buf: Buffer = chunk
      let at = 0
      while (at < buf.length) {
        const length = buf.copy(data, n, at, at + bytes - n)
        n += length
        at += length
        if (n === bytes) {
          yield data
          data = Buffer.allocUnsafe(bytes)
          n = 0
        }
      }
    }
    if ((await done) !== 0 || n) throw Error('Video decode failed: ' + errors)
  } finally {
    if (decoder.exitCode === null) decoder.kill()
  }
}

// Source times are monotone within a clip. Only a bounded reverse block is
// retained, even if a long 4K clip is reversed. Use actual PTS for VFR inputs.
export async function* videoFrames(
  file: string,
  times: number[],
  filter = ''
): AsyncGenerator<Canvas> {
  const info = await inspectMedia(file, false)
  const { width: w, height: h } = info
  if (!w || !h || !times.length) throw Error('No visual stream in ' + file)
  const first = Math.min(...times),
    last = Math.max(...times)
  const offset = info.startTime
  const raw = await runMediaProcess(mediaBinaries().ffprobe, [
    '-v',
    'error',
    '-select_streams',
    'v:0',
    '-read_intervals',
    Math.max(0, first + offset - 1) + '%' + (last + offset + 1),
    '-show_entries',
    'frame=best_effort_timestamp_time',
    '-of',
    'csv=p=0',
    file
  ])
  const pts = raw
    .trim()
    .split(/\r?\n/)
    .map((line) => parseFloat(line) - offset)
    .filter(Number.isFinite)
  if (!pts.length) throw Error('No frames at ' + first + ' in ' + file)
  const indexes = times.map((t) => {
    let a = 0,
      b = pts.length
    while (b - a > 1) {
      const m = (a + b) >> 1
      if (pts[m] <= t + 1e-6) a = m
      else b = m
    }
    return a
  })
  const reverse = times[0] > times.at(-1)!
  const cap = Math.max(1, Math.floor((32 * 1024 * 1024) / (w * h * 4)))
  const canvas = createCanvas(w, h),
    ctx = canvas.getContext('2d')
  let cursor = 0
  while (cursor < times.length) {
    let stop = cursor + 1
    while (stop < times.length && (!reverse || indexes[cursor] - indexes[stop] < cap)) stop++
    const lo = Math.min(indexes[cursor], indexes[stop - 1]),
      hi = Math.max(indexes[cursor], indexes[stop - 1])
    const block: Buffer[] = []
    let index = lo
    const draw = (data: Buffer) =>
      ctx.putImageData(
        new ImageData(new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), w, h),
        0,
        0
      )
    for await (const data of decode(file, w, h, pts[lo], hi - lo + 1, filter, info.video)) {
      if (reverse) block.push(data)
      else if (index === indexes[cursor]) {
        draw(data)
        while (cursor < stop && indexes[cursor] === index) {
          cursor++
          yield canvas
        }
      }
      index++
    }
    if (index !== hi + 1) throw Error('Missing decoded frames in ' + file)
    if (reverse)
      while (cursor < stop) {
        draw(block[indexes[cursor++] - lo])
        yield canvas
      }
  }
}
