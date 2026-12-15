import path from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod/v4'
import {
  dimensionsSchema,
  frameRateSchema,
  rangeSchema,
  trackSchema,
  type ExportInput
} from './schema'

export const commands = {
  probe: {
    usage: 'probe <素材> [--audio]',
    description: '查看时长、显示尺寸、帧率和媒体流。--audio 分析响度、真峰值和静音区间。',
    options: ['audio']
  },
  timeline: {
    usage: 'timeline <工程.json> [--track V2] [--range 3,4] [--offset 0] [--id 对象ID]',
    description:
      '默认查看画布、时长与轨道概览。按轨道或工程时间查询相交的对象，nextOffset 传给 --offset 继续。--id 单查完整对象。',
    options: ['track', 'range', 'offset', 'id']
  },
  apply: {
    usage: 'apply <工程.json> --file <操作.json>',
    description:
      '按 JSON 数组依次修改工程，全部成功才保存一次，不渲染。返回 duration 和新建对象 createdIds。',
    options: ['file']
  },
  frames: {
    usage: 'frames --source <素材或工程> --times 1,3.5 --out <目录>',
    description: '提取 PNG 检查帧。返回 frames 数组，每项包含实际帧 timeSeconds 和绝对路径 path。',
    options: ['source', 'times', 'out']
  },
  export: {
    usage:
      'export <工程.json> --out <文件> [--range 2,6] [--quality preview|final] [--size 1920x1080] [--fps 30] [--track V2]',
    description:
      '导出视频 MP4/WebM、混音 WAV/M4A 或字幕 SRT/VTT，返回 outputPath。字幕必须用 --track 指定轨道。默认正式输出整片，preview 最长边 1280，只缩小。视频尺寸为偶数并保持工程比例，帧率支持分数。',
    options: ['out', 'range', 'quality', 'size', 'fps', 'track']
  }
}
export type Command = keyof typeof commands
const options: Record<string, { type: 'boolean' | 'string' }> = { audio: { type: 'boolean' } }
for (const c of Object.values(commands))
  for (const key of c.options) options[key] ??= { type: 'string' }

function numbers(value: string) {
  return value.split(',').map((s) =>
    z
      .number()
      .nonnegative()
      .parse(s.trim() ? Number(s) : NaN)
  )
}
export function parseVideoArgs(argv: string[], cwd: string) {
  const [name, ...args] = argv
  if (!Object.hasOwn(commands, name)) throw Error('See ncurator-video --help')
  const command = name as Command
  const { values, positionals } = parseArgs({ args, allowPositionals: true, options, strict: true })
  for (const opt of Object.keys(values))
    if (!commands[command].options.includes(opt))
      throw Error('Unexpected --' + opt + ' for ' + command)
  if (positionals.length !== (command === 'frames' ? 0 : 1)) throw Error(commands[command].usage)
  const resolve = (s?: string | boolean) => path.resolve(cwd, z.string().min(1).parse(s))
  const file = resolve(positionals[0] ?? values.source)
  if (command === 'probe') return { command, file, audio: !!values.audio }
  if (command !== 'frames' && !/\.json$/i.test(file)) throw Error('Expected a JSON project path')
  if (command === 'apply') return { command, file, operations: resolve(values.file) }
  let range
  if (values.range !== undefined) {
    const [start, end] = z.tuple([z.number(), z.number()]).parse(numbers(String(values.range)))
    range = rangeSchema.parse({ start, end })
  }
  const track = trackSchema.optional().parse(values.track)
  if (command === 'timeline') {
    if (values.id && (range || track || values.offset)) throw Error('Use --id alone')
    return {
      command,
      file,
      range,
      track,
      id: z.string().min(1).optional().parse(values.id),
      offset: z.coerce.number().int().nonnegative().optional().parse(values.offset)
    }
  }
  const out = resolve(values.out)
  if (command === 'frames') {
    const times = numbers(z.string().min(1).parse(values.times))
    if (times.length > 100) throw Error('Request at most 100 frames at a time')
    return { command, file, out, times }
  }
  const fields = { editPath: file, outputPath: out, range }
  const ext = path.extname(out).toLowerCase()
  let output: ExportInput
  if (['.webm', '.mp4'].includes(ext)) {
    if (track) throw Error('--track selects subtitles only')
    const size = values.size ? String(values.size).split('x').map(Number) : undefined
    if (size && size.length !== 2) throw Error('Expected --size WIDTHxHEIGHT')
    output = {
      ...fields,
      kind: 'video',
      quality: z.enum(['preview', 'final']).optional().parse(values.quality),
      fps: frameRateSchema.optional().parse(values.fps),
      size: size ? dimensionsSchema.parse({ width: size[0], height: size[1] }) : undefined
    }
  } else {
    if (values.size || values.fps || values.quality)
      throw Error('Video options require MP4 or WebM')
    if (['.srt', '.vtt'].includes(ext) && track?.startsWith('V'))
      output = { ...fields, kind: 'subtitles', track }
    else if (['.wav', '.m4a'].includes(ext) && !track) output = { ...fields, kind: 'audio' }
    else throw Error('Unsupported output or missing subtitle --track Vn')
  }
  return { command, file, output }
}
export class OperationError extends Error {
  constructor(
    message: string,
    readonly index: number,
    readonly op?: string,
    readonly field?: string
  ) {
    super(message)
  }
}
export function failure(reason: unknown) {
  if (reason instanceof OperationError)
    return { error: reason.message, index: reason.index, op: reason.op, field: reason.field }
  if (reason instanceof z.ZodError) {
    const issue = reason.issues[0]
    return { error: issue.message, field: issue.path.join('.') || undefined }
  }
  return { error: reason instanceof Error ? reason.message : String(reason) }
}
