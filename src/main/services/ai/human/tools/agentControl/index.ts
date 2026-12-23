import { bindTool } from '../utils/bindTool'
import { loadableToolsets } from '../../toolsets'
import { buildMemoryTool } from './memory'
import type { ToolFamilyDefinition } from '../types'
import { createToolEventEmitter } from '../utils/toolEvents'
import { withToolLifecycle } from '../utils/lifecycle'
import { prepareImagesForMainModel } from './readImage'
import { resolveToolErrorMessage } from '../../shared/toolError'

const nodeOnly = async () => {
  throw new Error('工具必须由专用节点执行')
}

// 加载、计划和提问由各自节点处理；图片读取和子任务派发在公共 hand 工具链执行。
export const agentControlToolFamily: ToolFamilyDefinition = {
  familyId: 'agent-control',
  buildTools: (input) => {
    const { ctx } = input
    const readImage = bindTool('read_image', {
      execute: async (args) => {
        const images = await prepareImagesForMainModel({
          partnerId: ctx.partnerId,
          paths: args.paths
        })
        return { images }
      }
    })

    const delegate = bindTool('delegate_to_subagent', {
      execute: async (args, toolName) =>
        await withToolLifecycle({
          emitter: createToolEventEmitter({ ctx, runId: ctx.runId, stage: 'human_hand' }),
          toolName,
          args,
          execute: async (session) => {
            const children = await ctx.startSubagents(
              args.agents.map(({ name, agentId, instruction }) =>
                agentId ? { agentId, instruction } : { name: name!, instruction }
              ),
              session.toolCallId
            )
            const data = { status: 'accepted', children }
            const result = {
              toolName,
              ok: true,
              data
            }
            session.succeed(result)
            return data
          },
          onError: (error, session) => session.fail(resolveToolErrorMessage(toolName, error))
        })
    })
    return [
      bindTool('list_agent', { execute: async () => ({ agents: ctx.listAgents() }) }),
      ...(loadableToolsets(ctx).length
        ? [bindTool('load_toolset', { ctx, execute: nodeOnly })]
        : []),
      bindTool('load_skill', { execute: nodeOnly }),
      bindTool('update_plan', { execute: nodeOnly }),
      readImage,
      bindTool('ask_user_question', { execute: nodeOnly }),
      delegate,
      buildMemoryTool(input)
    ]
  }
}
