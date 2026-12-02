import path from 'node:path'
import { z } from 'zod/v4'
import { mediaBinaries, runMediaProcess, hashMediaFile } from '../MediaProcess'
import type { Range } from '../../ai/human/tools/videoEditing/toolSchemas'
import type { Clip } from './recipe'
import { randomUUID } from 'node:crypto'

export const ffmpeg = (args: string[], signal?: AbortSignal, cwd?: string) =>
  runMediaProcess(
    mediaBinaries().ffmpeg,
    ['-hide_banner', '-nostdin', '-v', 'error', '-filter_complex_threads', '2', ...args],
    signal,
    undefined,
    cwd
  )
export async function probe(file: string, signal?: AbortSignal) {
  const raw = await runMediaProcess(
    mediaBinaries().ffprobe,
    ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file],
    signal
  )
  return z
    .object({
      streams: z.array(
        z.object({
          codec_type: z.string(),
          codec_name: z.string(),
          width: z.number().optional(),
          height: z.number().optional(),
          avg_frame_rate: z.string().optional(),
          side_data_list: z.array(z.object({ rotation: z.number().optional() })).optional()
        })
      ),
      format: z.object({
        duration: z.string().optional(),
        format_name: z.string(),
        start_time: z.string().optional()
      })
    })
    .parse(JSON.parse(raw))
}
export async function importMedia(
  item: { path: string; sourceRange?: Range; duration?: number; includeAudio?: boolean },
  track: string,
  start: number,
  signal?: AbortSignal
) {
  if (!path.isAbsolute(item.path)) throw Error('Media path must be absolute')
  const info = await probe(item.path, signal),
    v = info.streams.find((s) => s.codec_type === 'video'),
    audio = info.streams.some((s) => s.codec_type === 'audio')
  const visual = track.startsWith('V'),
    still = !!v && (/image2|_pipe/.test(info.format.format_name) || !info.format.duration)
  if ((visual && !v) || (!visual && !audio)) throw Error('No requested stream in ' + item.path)
  if (still ? !item.duration || item.sourceRange : item.duration !== undefined)
    throw Error('Only still images require duration and cannot use sourceRange')
  const duration = still ? item.duration! : Number(info.format.duration)
  const range = item.sourceRange ?? { start: 0, end: duration }
  if (!Number.isFinite(duration) || range.end > duration + 0.000001)
    throw Error('sourceRange exceeds source duration: ' + duration)
  const id = randomUUID()
  const clip: Clip = {
    id,
    lineage: id,
    kind: visual ? (still ? 'image' : 'video') : 'audio',
    track,
    start,
    duration: range.end - range.start,
    path: item.path,
    sourceRange: range,
    rate: 1,
    hasAudio: audio,
    includeAudio: !visual || item.includeAudio !== false,
    mediaDuration: duration,
    fingerprint: await hashMediaFile(item.path, signal)
  }
  const rotated = !!v?.side_data_list?.some((d) => Math.abs(d.rotation ?? 0) % 180 === 90)
  return {
    clip,
    canvas:
      v && !still
        ? {
            width: (rotated ? v.height : v.width)!,
            height: (rotated ? v.width : v.height)!,
            fps: v.avg_frame_rate && v.avg_frame_rate !== '0/0' ? v.avg_frame_rate : '30'
          }
        : undefined
  }
}

export async function frameTime(file: string, time: number, signal?: AbortSignal) {
  const meta = await probe(file, signal)
  if (time >= Number(meta.format.duration)) throw Error('Frame time exceeds source duration')
  const offset = Number(meta.format.start_time ?? 0)
  const pts = await runMediaProcess(
    mediaBinaries().ffprobe,
    [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-read_intervals',
      Math.max(0, offset + time - 1) + '%' + (offset + time + 1),
      '-show_entries',
      'frame=best_effort_timestamp_time',
      '-of',
      'csv=p=0',
      file
    ],
    signal
  )
  const values = pts
    .trim()
    .split(/\r?\n/)
    .map((s) => parseFloat(s) - offset)
    .filter(Number.isFinite)
  const result = values.filter((t) => t <= time + 0.000001).at(-1) ?? values[0]
  if (result === undefined) throw Error('No decodable video frame at ' + time)
  return Math.max(0, result)
}
