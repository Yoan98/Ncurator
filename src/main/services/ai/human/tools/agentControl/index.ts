import { bindTool } from '../utils/bindTool'
import { loadableToolsets } from '../../toolsets'
import { buildMemoryTool } from './memory'
import type { ToolFamilyDefinition } from '../types'
import { prepareImagesForMainModel } from './readImage'

const nodeOnly = async () => {
  throw new Error('工具必须由专用节点执行')
}

// 加载、计划、提问与基础能力常驻；图片读取在公共 hand 工具链执行。
export const agentControlToolFamily: ToolFamilyDefinition = {
  familyId: 'agent-control',
  buildTools: (input) => {
    const { ctx } = input
    return [
      ...(loadableToolsets(ctx).length
        ? [bindTool('load_toolset', { ctx, execute: nodeOnly })]
        : []),
      bindTool('load_skill', { execute: nodeOnly }),
      bindTool('update_plan', { execute: nodeOnly }),
      bindTool('read_image', {
        execute: async (args) => {
          const images = await prepareImagesForMainModel({
            partnerId: ctx.partnerId,
            paths: args.paths
          })
          return { images }
        }
      }),
      bindTool('ask_user_question', { execute: nodeOnly }),
      buildMemoryTool(input)
    ]
  }
}
