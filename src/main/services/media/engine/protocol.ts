import path from 'node:path'
import { parseArgs } from 'node:util'
import { z } from 'zod/v4'

export const sceneManifestSchema = z
  .object({
    entry: z
      .string()
      .regex(/\.(?:mjs|js)$/iu, 'Scene entry must be a .mjs or .js module')
      .default('scene.mjs')
      .describe('场景目录内的 ES 模块相对路径（.mjs 或 .js）'),
    canvas: z
      .object({
        width: z.number().int().min(2).max(8192).describe('画布宽度，像素'),
        height: z.number().int().min(2).max(8192).describe('画布高度，像素'),
        fps: z.number().positive().max(120).default(30).describe('输出帧率')
      })
      .strict()
      .describe('画布配置，总像素不超过 33554432'),
    durationSeconds: z.number().positive().optional().describe('场景时长，单位秒，视频输出时必填'),
    resources: z
      .record(z.string(), z.string())
      .default({})
      .describe('素材名称到本地文件路径的映射；相对路径以配置文件所在目录为基准，也支持绝对路径'),
    seed: z.number().int().default(1).describe('供代码生成可重复随机内容的种子')
  })
  .strict()
  .refine((value) => value.canvas.width * value.canvas.height <= 33_554_432, {
    message: 'Scene canvas exceeds 33554432 pixels'
  })

export type SceneManifest = z.infer<typeof sceneManifestSchema> & { durationSeconds: number }

export const drawingFormatSchema = z.enum(['png', 'jpeg', 'webp', 'mp4', 'webm'])
export type DrawingFormat = z.infer<typeof drawingFormatSchema>

export const parseTimes = (raw?: string): number[] => {
  if (!raw) throw new Error('--times requires a comma-separated list of seconds')
  const parts = raw.split(',')
  if (parts.some((part) => !part.trim())) throw new Error('Invalid check time')
  const times = parts.map(Number)
  if (times.some((time) => !Number.isFinite(time) || time < 0))
    throw new Error('Invalid check time')
  return times
}

export const parseDrawingArgs = (argv: string[]) => {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      source: { type: 'string' },
      out: { type: 'string' },
      times: { type: 'string' },
      at: { type: 'string' }
    }
  })
  const operation = positionals[0]
  const { source, out } = values
  if (
    positionals.length !== 1 ||
    !['frames', 'render'].includes(operation || '') ||
    !source ||
    !out
  )
    throw Error('Expected render or frames with --source and --out. See ncurator-drawing --help')
  if (!path.isAbsolute(out) || !path.isAbsolute(source))
    throw Error('Input and output must be absolute paths')
  const extension = path.extname(out).slice(1).toLowerCase()
  const format =
    operation === 'render'
      ? drawingFormatSchema.parse(extension === 'jpg' ? 'jpeg' : extension)
      : undefined
  const movie = format === 'mp4' || format === 'webm'
  if (operation === 'frames') parseTimes(values.times)
  else if (values.times !== undefined) throw Error('--times is only for frames')
  if (
    values.at !== undefined &&
    (movie ||
      !format ||
      !values.at.trim() ||
      !Number.isFinite(Number(values.at)) ||
      Number(values.at) < 0)
  )
    throw Error('--at requires an image output and a time in seconds')
  const media = operation === 'frames' && path.extname(source).toLowerCase() !== '.json'
  return { operation, source, out, format, movie, media, values }
}
