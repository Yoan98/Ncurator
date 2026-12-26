import { bindTool } from '../utils/bindTool'
import { resolveToolCallId } from '../utils/toolEvents'
import type { ToolFamilyDefinition } from '../types'
import { COMPUTER_USE_DISABLED } from '../../../../computerUse/consent'
import type { ComputerUseProgram } from './toolSchemas'

export const computerUseToolFamily: ToolFamilyDefinition = {
  familyId: 'computer-use',
  buildTools: ({ ctx, runId, taskId }) => {
    const invoke = (program?: ComputerUseProgram) => {
      ctx.checkCancelled()
      if (!ctx.computerUse) return Promise.resolve({ error: COMPUTER_USE_DISABLED })
      return ctx.computerUse({
        runId,
        taskId,
        partnerId: ctx.partnerOwnerId ?? ctx.partnerId,
        signal: ctx.abortSignal,
        requestApproval: ctx.requestApprovalBatch,
        originToolCallId: resolveToolCallId(program ? 'cua_run_code' : 'cua_get_api_reference'),
        program
      })
    }
    return [
      bindTool('cua_get_api_reference', {
        execute: async () => invoke()
      }),
      bindTool('cua_run_code', {
        execute: async (args) => invoke(args)
      })
    ]
  }
}
