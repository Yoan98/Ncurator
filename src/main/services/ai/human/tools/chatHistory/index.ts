import { bindTool } from '../utils/bindTool'
import type { ToolFamilyDefinition } from '../types'
import { createToolEventEmitter } from '../utils/toolEvents'
export const chatHistoryToolFamily: ToolFamilyDefinition = {
  familyId: 'chat-history',
  buildTools: ({ ctx, runId, taskId }) => [
    bindTool('read_chat_history', {
      emitter: createToolEventEmitter({ ctx, runId, taskId }),
      execute: async (args) => {
        ctx.checkCancelled()
        if (ctx.isSubagent || ctx.sideChat || !ctx.readChatHistory)
          throw new Error('读取会话历史失败，请稍后重试。')
        return ctx.readChatHistory(args)
      }
    })
  ]
}
