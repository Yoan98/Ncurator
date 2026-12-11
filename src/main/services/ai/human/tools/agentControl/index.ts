import { buildMemoryTool } from './memory'
import { tool } from '@langchain/core/tools'
import type { ToolFamilyDefinition } from '../types'
import {
  DELEGATE_TO_SUBAGENT_TOOL_SPEC,
  LIST_AGENT_TOOL_SPEC,
  ASK_USER_QUESTION_TOOL_SPEC,
  LOAD_TOOLSET_TOOL_SPEC,
  LOAD_SKILL_TOOL_SPEC,
  READ_IMAGE_TOOL_SPEC,
  UPDATE_PLAN_TOOL_SPEC
} from './toolSpecs'
import { createToolEventEmitter } from '../utils/toolEvents'
import { withToolLifecycle } from '../utils/lifecycle'
import { prepareImagesForMainModel } from './readImage'
import { FreeModelCatalogService } from '../../../../llm/FreeModelCatalogService'
import { isFreeModelWithoutVision } from '../../../../../../shared/messageLogVisionContext'
import { resolveToolErrorMessage } from '../../shared/toolError'

// 加载、计划和提问由各自节点处理；图片读取和子任务派发在公共 hand 工具链执行。
export const agentControlToolFamily: ToolFamilyDefinition = {
  familyId: 'agent-control',
  buildTools: (input) => {
    const { ctx } = input
    const loadToolset = tool(async () => ({}), {
      name: LOAD_TOOLSET_TOOL_SPEC.name,
      description: LOAD_TOOLSET_TOOL_SPEC.promptSpec.description,
      schema: LOAD_TOOLSET_TOOL_SPEC.inputSchema
    })

    const loadSkill = tool(async () => ({}), {
      name: LOAD_SKILL_TOOL_SPEC.name,
      description: LOAD_SKILL_TOOL_SPEC.promptSpec.description,
      schema: LOAD_SKILL_TOOL_SPEC.inputSchema
    })

    const updatePlan = tool(async () => ({}), {
      name: UPDATE_PLAN_TOOL_SPEC.name,
      description: UPDATE_PLAN_TOOL_SPEC.promptSpec.description,
      schema: UPDATE_PLAN_TOOL_SPEC.inputSchema
    })

    const readImage = tool(
      async (args) => {
        const config = await ctx.getLlmConfig()
        if (
          isFreeModelWithoutVision({
            mainModel: { configId: config.id, modelName: config.model_name },
            freeModels: FreeModelCatalogService.getInstance().listPublicModels()
          })
        ) {
          return {
            error:
              'The current model does not support image input. No image content was loaded. Do not retry read_image with this model or infer image contents. Explain this limitation to the user and continue with available text. If image contents are needed, suggest switching to a model with vision support.'
          }
        }
        const images = await prepareImagesForMainModel({
          partnerId: ctx.partnerId,
          paths: args.paths
        })
        return { images }
      },
      {
        name: READ_IMAGE_TOOL_SPEC.name,
        description: READ_IMAGE_TOOL_SPEC.promptSpec.description,
        schema: READ_IMAGE_TOOL_SPEC.inputSchema
      }
    )

    const askUserQuestion = tool(async () => ({}), {
      name: ASK_USER_QUESTION_TOOL_SPEC.name,
      description: ASK_USER_QUESTION_TOOL_SPEC.promptSpec.description,
      schema: ASK_USER_QUESTION_TOOL_SPEC.inputSchema
    })

    const delegate = tool(
      async (args) =>
        await withToolLifecycle({
          emitter: createToolEventEmitter({ ctx, runId: ctx.runId, stage: 'human_hand' }),
          toolName: DELEGATE_TO_SUBAGENT_TOOL_SPEC.name,
          args,
          execute: async (session) => {
            const children = await ctx.startSubagents(args.agents, session.toolCallId)
            const data = { status: 'accepted', children }
            const result = {
              toolName: DELEGATE_TO_SUBAGENT_TOOL_SPEC.name,
              ok: true,
              data
            }
            session.succeed(undefined, result)
            return data
          },
          onError: (error, session) =>
            session.fail(resolveToolErrorMessage(DELEGATE_TO_SUBAGENT_TOOL_SPEC.name, error))
        }),
      {
        name: DELEGATE_TO_SUBAGENT_TOOL_SPEC.name,
        description: DELEGATE_TO_SUBAGENT_TOOL_SPEC.promptSpec.description,
        schema: DELEGATE_TO_SUBAGENT_TOOL_SPEC.inputSchema
      }
    )
    const list = tool(async () => ({ agents: ctx.listAgents() }), {
      name: LIST_AGENT_TOOL_SPEC.name,
      description: LIST_AGENT_TOOL_SPEC.promptSpec.description,
      schema: LIST_AGENT_TOOL_SPEC.inputSchema
    })
    return [
      list,
      loadToolset,
      loadSkill,
      updatePlan,
      readImage,
      askUserQuestion,
      delegate,
      buildMemoryTool(input)
    ]
  }
}
