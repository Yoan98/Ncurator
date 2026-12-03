import path from 'node:path'
import { z } from 'zod/v4'

const absolutePath = z.string().min(1).refine(path.isAbsolute, '须为本地绝对路径')

export const generateImageSchema = z
  .strictObject({
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(32_768)
      .describe('画面要求；有参考图时说明各图的用途、保留与修改内容。'),
    outputPath: absolutePath
      .refine(
        (value) => /^\.(png|jpe?g)$/iu.test(path.extname(value)),
        '扩展名须为 .png、.jpg 或 .jpeg'
      )
      .describe('新图片的本地绝对路径，扩展名为 .png、.jpg 或 .jpeg。'),
    referencePaths: z
      .array(absolutePath)
      .optional()
      .describe('按引用顺序提供本地 PNG、JPEG 或 WebP 图片的绝对路径，每张最多 30 MiB。'),
    size: z
      .string()
      .regex(/^[1-9]\d*x[1-9]\d*$/u, '须为正整数像素宽x高')
      .optional()
      .describe('输出宽x高，单位为像素。省略时使用首张参考图的尺寸，无参考图时使用 1024x1024。'),
    transparent: z.boolean().optional().describe('生成透明背景，默认关闭，开启时须输出 PNG。')
  })
  .refine(
    ({ transparent, outputPath }) =>
      !transparent || path.extname(outputPath).toLowerCase() === '.png',
    {
      path: ['outputPath'],
      message: '透明背景须使用 .png 输出路径'
    }
  )

export type GenerateImageInput = z.infer<typeof generateImageSchema>
export type GenerateImageOutput = { actualSize?: string }
