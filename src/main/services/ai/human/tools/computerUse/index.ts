import { resolveToolCallId } from '../utils/toolEvents'
import { tool } from '@langchain/core/tools'
import type { ToolFamilyDefinition } from '../types'
import { COMPUTER_USE_TOOL_SPECS } from './toolSpecs'
import { COMPUTER_USE_DISABLED } from '../../../../computerUse/consent'
import type { ComputerUseProgram } from './toolSchemas'

export const computerUseToolFamily: ToolFamilyDefinition = {
  familyId: 'computer-use',
  buildTools: ({ ctx, runId, taskId }) => {
    const [reference, run] = COMPUTER_USE_TOOL_SPECS
    const invoke = (program?: ComputerUseProgram) => {
      ctx.checkCancelled()
      if (!ctx.computerUse) return Promise.resolve({ error: COMPUTER_USE_DISABLED })
      return ctx.computerUse({
        runId,
        taskId,
        partnerId: ctx.partnerId,
        signal: ctx.abortSignal,
        requestApproval: ctx.requestApprovalBatch,
        originToolCallId: resolveToolCallId(program ? 'cua_run_code' : 'cua_get_api_reference'),
        program
      })
    }
    return [
      tool(async () => invoke(), { ...reference.promptSpec, schema: reference.inputSchema }),
      tool(async (args) => invoke(args), { ...run.promptSpec, schema: run.inputSchema })
    ]
  }
}
