import {
  renderGenerateImageModelResult,
  renderGenericModelError
} from '../../shared/modelToolResultRenderers'
import { readToolErrorMessage } from '../../shared/toolError'
import type { HumanToolSpec } from '../types'
import { createStaticExecutionMetaResolver, readStringArg } from '../utils/toolSpecUtils'
import { generateImageSchema, type GenerateImageInput } from './toolSchemas'

export const IMAGE_GENERATION_DISABLED = '生图工具已被用户关闭'

export const GENERATE_IMAGE_TOOL_SPEC: HumanToolSpec<
  GenerateImageInput,
  'generate_image',
  'image-generation'
> = {
  name: 'generate_image',
  familyId: 'image-generation',
  toolsetIds: ['image-generation'],
  inputSchema: generateImageSchema,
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
    renderSuccess: renderGenerateImageModelResult,
    renderError: (input) =>
      readToolErrorMessage(input.data) === IMAGE_GENERATION_DISABLED
        ? IMAGE_GENERATION_DISABLED
        : renderGenericModelError(input)
  }
}

export const IMAGE_GENERATION_TOOL_SPECS = [GENERATE_IMAGE_TOOL_SPEC] as const
