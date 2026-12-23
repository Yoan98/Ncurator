import { bindTool } from '../utils/bindTool'
import type { ToolFamilyBuildInput } from '../types'
import { createToolEventEmitter } from '../utils/toolEvents'

export function buildMemoryTool({ ctx, runId, taskId }: ToolFamilyBuildInput) {
  const emitter = createToolEventEmitter({ ctx, runId, taskId })
  return bindTool('memory', {
    emitter,
    execute: async (args) => {
      ctx.checkCancelled()
      if (ctx.isSubagent) throw new Error('只有主 agent 可以修改记忆')
      if (!ctx.partnerMemory) throw new Error('记忆服务不可用')
      if (args.action === 'append' && args.content)
        ctx.partnerMemory.propose(ctx.partnerId, { action: 'append', content: args.content })
      else if (args.action === 'edit' && args.edits)
        ctx.partnerMemory.propose(ctx.partnerId, { action: 'edit', edits: args.edits })
      else throw new Error('记忆变更缺少内容')
      return {}
    }
  })
}
