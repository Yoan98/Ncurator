import path from 'node:path'
import { z } from 'zod/v4'
import { mediaBinaries, runMediaProcess, hashMediaFile } from '../MediaProcess'
import type { Range } from './schema'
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
          channels: z.number().optional(),
          sample_rate: z.string().optional(),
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
// Reuse expensive probes and checksums only during a single atomic edit.
export type ImportCache = Map<
  string,
  { info: Awaited<ReturnType<typeof probe>>; fingerprint: string }
>
export async function importMedia(
  item: {
    path: string
    sourceRange?: Range
    duration?: number
    includeAudio?: boolean
    audioStream?: number
  },
  track: string,
  start: number,
  signal?: AbortSignal,
  cache?: ImportCache
) {
  if (!path.isAbsolute(item.path)) throw Error('Media path must be absolute')
  let material = cache?.get(item.path)
  if (!material) {
    material = {
      info: await probe(item.path, signal),
      fingerprint: await hashMediaFile(item.path, signal)
    }
    cache?.set(item.path, material)
  }
  const info = material.info,
    v = info.streams.find((s) => s.codec_type === 'video'),
    audio = info.streams.some((s) => s.codec_type === 'audio')
  if (
    item.audioStream !== undefined &&
    item.audioStream >= info.streams.filter((s) => s.codec_type === 'audio').length
  )
    throw Error('No such audio stream')
  const visual = track.startsWith('V'),
    still = !!v && (/image2|_pipe/.test(info.format.format_name) || !info.format.duration)
  if ((visual && !v) || (!visual && !audio)) throw Error('No requested stream in ' + item.path)
  if (still ? !item.duration || item.sourceRange : item.duration !== undefined)
    throw Error('Only still images require duration and cannot use sourceRange')
  const duration = still ? item.duration! : Number(info.format.duration)
  const range = item.sourceRange ?? { start: 0, end: duration }
  if (!Number.isFinite(duration) || range.end > duration + 0.000001)
    throw Error('sourceRange.end ' + range.end + ' exceeds source duration: ' + duration)
  const id = randomUUID()
  const clip: Clip = {
    id,
    kind: visual ? (still ? 'image' : 'video') : 'audio',
    track,
    start,
    duration: range.end - range.start,
    path: item.path,
    sourceRange: range,
    rate: 1,
    hasAudio: audio,
    audioStream: item.audioStream,
    includeAudio: !visual || item.includeAudio !== false,
    mediaDuration: duration,
    fingerprint: material.fingerprint
  }
  const rotated = !!v?.side_data_list?.some((d) => Math.abs(d.rotation ?? 0) % 180 === 90)
  return {
    clip,
    canvas:
      visual && v && !still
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
  const interval = Math.max(0, offset + time - 1) + '%' + (offset + time + 1)
  const timestamps = async (entries: string) => {
    const raw = await runMediaProcess(
      mediaBinaries().ffprobe,
      [
        '-v',
        'error',
        '-select_streams',
        'v:0',
        '-read_intervals',
        interval,
        '-show_entries',
        entries,
        '-of',
        'csv=p=0',
        file
      ],
      signal
    )
    return raw
      .trim()
      .split(/\r?\n/)
      .map((line) => {
        const [pts, flags] = line.split(',')
        return flags?.includes('D') ? NaN : parseFloat(pts) - offset
      })
      .filter(Number.isFinite)
      .sort((a, b) => a - b)
  }
  // MP4 stores presentation timestamps per sample. Reading them avoids decoding
  // the previous GOP twice. Packet order can differ from presentation order.
  const codec = meta.streams.find((s) => s.codec_type === 'video')?.codec_name
  const indexed =
    meta.format.format_name.split(',').includes('mp4') && (codec === 'h264' || codec === 'hevc')
  const packets = indexed ? await timestamps('packet=pts_time,flags') : []
  const values =
    packets.length && packets[0] <= time + 1e-6
      ? packets
      : await timestamps('frame=best_effort_timestamp_time')
  const result = values.filter((t) => t <= time + 0.000001).at(-1) ?? values[0]
  if (result === undefined) throw Error('No decodable video frame at ' + time)
  return Math.max(0, result)
}

export async function inspectMedia(file: string, analyse: boolean, signal?: AbortSignal) {
  const { streams, format } = await probe(file, signal)
  const video = streams.find((s) => s.codec_type === 'video')
  const rotated = video?.side_data_list?.some((s) => Math.abs(s.rotation ?? 0) % 180 === 90)
  const audio = streams
    .filter((s) => s.codec_type === 'audio')
    .map((s, index) => ({
      index,
      codec: s.codec_name,
      channels: s.channels,
      sampleRate: Number(s.sample_rate)
    }))
  const duration = format.duration ? Number(format.duration) : undefined
  const result = {
    duration,
    startTime: Number(format.start_time ?? 0),
    rotation: video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation,
    width: rotated ? video?.height : video?.width,
    height: rotated ? video?.width : video?.height,
    fps: video?.avg_frame_rate === '0/0' ? undefined : video?.avg_frame_rate,
    video: video?.codec_name,
    audio
  }
  if (!analyse || !audio.length) return result
  const analysis = await analyseAudio(file, signal)
  const last = analysis.silence.at(-1)
  if (last && last.end === undefined) last.end = duration
  return { ...result, analysis }
}

export async function analyseAudio(file: string, signal?: AbortSignal) {
  const silence: { start: number; end?: number }[] = []
  let silenceCount = 0
  let lufs: number | undefined
  let peak: number | undefined
  let pending = ''
  // ebur128 按 100ms 输出累计峰值。补两帧静音冲刷末尾不足一帧的采样和重采样延迟，
  // 补帧只参与峰值测量，不计入响度及静音区间。
  const tail: string[][] = []
  function readLevels(frame: string[]) {
    for (const entry of frame) {
      const [key, raw] = entry.split('=')
      const value = Number(raw)
      if (!Number.isFinite(value)) continue
      if (key === 'lavfi.r128.I') lufs = value
      if (key === 'lavfi.silence_start' && ++silenceCount <= 100) silence.push({ start: value })
      if (key === 'lavfi.silence_end' && silenceCount <= 100 && silence.length)
        silence[silence.length - 1].end = value
    }
  }
  function collect(chunk: string) {
    const lines = (pending + chunk).split(/\r?\n/)
    pending = lines.pop()!
    for (const line of lines) {
      if (line.startsWith('lavfi.r128.true_peak=')) {
        peak = Number(line.split('=')[1])
      } else if (line.startsWith('frame:')) {
        tail.push([])
        if (tail.length > 2) readLevels(tail.shift()!)
      } else if (line.startsWith('lavfi.r128.I=') || line.startsWith('lavfi.silence_')) {
        tail.at(-1)?.push(line)
      }
    }
  }
  await runMediaProcess(
    mediaBinaries().ffmpeg,
    [
      '-v',
      'error',
      '-nostdin',
      '-xerror',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-af',
      'apad=pad_dur=0.2,ebur128=metadata=1:peak=true,silencedetect=n=-45dB:d=0.25,ametadata=print:file=-',
      '-f',
      'null',
      '-'
    ],
    signal,
    undefined,
    undefined,
    collect
  )
  collect('\n')
  if (peak === undefined || !Number.isFinite(peak) || peak < 0)
    throw Error('Could not measure audio true peak')
  return { lufs, peakDbtp: peak > 0 ? 20 * Math.log10(peak) : undefined, silence, silenceCount }
}
