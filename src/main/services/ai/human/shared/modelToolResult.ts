import type { JsonObject } from '../../../../../shared/types'
import type { AiRunContext } from '../../types'
import type { ToolCallResult } from '../types'
import { getToolSpec } from '../tools/registry'
import { renderGenericModelError, renderModelResultWith } from './modelToolResultRenderers'
import { buildTruncatedToolResultMessage, persistToolResult } from './toolResultPersistence'
import { estimateTextTokens, TOOL_RESULT_MAX_TOKENS, truncateMiddle } from '../utils/tokenEstimate'

export type ModelToolResultDelivery = {
  content: string
  ok: boolean
}

export const buildModelToolResultDelivery = async (input: {
  ctx: AiRunContext
  toolCallId: string
  args: JsonObject
  result: ToolCallResult
}): Promise<ModelToolResultDelivery> => {
  const spec = getToolSpec(input.result.toolName)
  const rendererInput = {
    toolName: input.result.toolName,
    args: input.args,
    data: input.result.data
  }
  const rendered = renderModelResultWith(
    input.result.ok
      ? spec?.modelResult?.renderSuccess
      : spec?.modelResult?.renderError || renderGenericModelError,
    rendererInput
  )

  const { content } = rendered
  if (!input.result.ok)
    return { content: truncateMiddle(content, TOOL_RESULT_MAX_TOKENS), ok: false }
  // Terminal pagination owns the cursor. Never turn a page (including its status) into a new file.
  if (input.result.toolName === 'terminal_run' || input.result.toolName === 'terminal_write_stdin')
    return { ...rendered, ok: true }
  if (estimateTextTokens(content) <= TOOL_RESULT_MAX_TOKENS) return { ...rendered, ok: true }

  let filePath: string
  try {
    filePath = await persistToolResult({ ctx: input.ctx, toolCallId: input.toolCallId, content })
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    return {
      ok: false,
      content: `错误：无法保存工具 ${input.result.toolName} 的结果：${reason}`
    }
  }
  return {
    ...rendered,
    ok: true,
    content: buildTruncatedToolResultMessage(content, filePath)
  }
}
