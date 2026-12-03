import { z } from 'zod/v4'
import type { HumanToolSpec } from '../types'
import { createStaticExecutionMetaResolver, readStringArg } from '../utils/toolSpecUtils'

const schema = z
  .object({
    prompt: z
      .string()
      .trim()
      .min(1)
      .max(32_768)
      .describe('画面要求；有参考图时说明各图的用途、保留与修改内容。'),
    outputPath: z.string().min(1).describe('新图片的本地绝对路径，扩展名为 .png、.jpg 或 .jpeg。'),
    referencePaths: z
      .array(z.string().min(1))
      .optional()
      .describe('按引用顺序提供本地 PNG、JPEG 或 WebP 图片的绝对路径。'),
    size: z
      .string()
      .regex(/^[1-9]\d*x[1-9]\d*$/)
      .optional()
      .describe('输出宽x高，单位为像素。省略时文生图使用 1024x1024，有参考图时沿用首图比例。'),
    transparent: z.boolean().optional().describe('生成透明背景，默认关闭，开启时须输出 PNG。')
  })
  .strict()

export type GenerateImageInput = z.infer<typeof schema>

export const GENERATE_IMAGE_TOOL_SPEC: HumanToolSpec<
  GenerateImageInput,
  'generate_image',
  'image-generation'
> = {
  name: 'generate_image',
  familyId: 'image-generation',
  toolsetIds: ['image-generation'],
  inputSchema: schema,
  promptSpec: {
    name: 'generate_image',
    description:
      '使用生图模型生成一张图片并保存到指定文件。可根据参考图修改指定内容、保留主体或构图。'
  },
  resolveExecutionMeta: createStaticExecutionMetaResolver({
    mutability: 'mutating',
    getResourceKey: (args) => readStringArg(args, 'outputPath')
  }),
  modelResult: {
    renderSuccess: ({ args, data }) => {
      const actualSize = data && typeof data === 'object' && !Array.isArray(data) && data.actualSize
      const size = actualSize ? `（实际尺寸 ${actualSize}，请求尺寸 ${args.size}）` : ''
      return `已生成图片：${args.outputPath}${size}`
    }
  }
}
