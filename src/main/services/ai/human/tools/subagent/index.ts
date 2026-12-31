import { bindTool } from '../utils/bindTool'
import { createToolEventEmitter } from '../utils/toolEvents'
import { withToolLifecycle } from '../utils/lifecycle'
import { resolveToolErrorMessage } from '../../shared/toolError'
import type { ToolFamilyDefinition } from '../types'

// 仅主伙伴可派发与查询子任务，角色权限由公共能力目录校验。
export const subagentToolFamily: ToolFamilyDefinition = {
  familyId: 'subagent',
  buildTools: ({ ctx, runId, taskId }) => {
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
      bindTool('list_agent', {
        emitter: createToolEventEmitter({ ctx, runId, taskId, stage: 'human_hand' }),
        execute: async () => ({ agents: ctx.listAgents() })
      }),
      delegate
    ]
  }
}
