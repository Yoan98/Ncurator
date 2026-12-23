import type { FamilyToolSpecs } from '../types'
import { renderGenerateImageModelResult } from '../../shared/modelToolResultRenderers'
import { generateImageSchema } from './toolSchemas'

export const imageGenerationToolSpecs = {
  generate_image: {
    description:
      '使用生图模型生成一张图片并保存到指定文件。可根据参考图修改指定内容、保留主体或构图。',
    inputSchema: generateImageSchema,
    modelResult: { renderSuccess: renderGenerateImageModelResult }
  }
} as const satisfies FamilyToolSpecs<'image-generation'>
