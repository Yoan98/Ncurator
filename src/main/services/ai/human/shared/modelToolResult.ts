import type { JsonObject } from '../../../../../shared/types'
import type { AiRunContext } from '../../types'
import type { ToolCallResult } from '../types'
import { getToolSpec } from '../tools/registry'
import { renderGenericModelError, renderModelResultWith } from './modelToolResultRenderers'
import {
  buildTruncatedToolResultMessage,
  countPhysicalLines,
  countUnicodeCharacters,
  countUtf8Bytes,
  persistToolResult,
  sliceUnicodeCharacters,
  sliceUnicodeCharactersFromEnd,
  TOOL_RESULT_HEAD_MAX_CHARS,
  TOOL_RESULT_SPILL_MAX_CHARS,
  TOOL_RESULT_TAIL_MAX_CHARS
} from './toolResultPersistence'

export type ModelToolResultDelivery = {
  content: string
  ok: boolean
  protectedSuffixLength?: number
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
  if (!input.result.ok) return { content, ok: false }
  const totalChars = countUnicodeCharacters(content)
  if (totalChars <= TOOL_RESULT_SPILL_MAX_CHARS) return { ...rendered, ok: true }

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
    content: buildTruncatedToolResultMessage({
      filePath,
      head: sliceUnicodeCharacters(content, TOOL_RESULT_HEAD_MAX_CHARS),
      tail: sliceUnicodeCharactersFromEnd(content, TOOL_RESULT_TAIL_MAX_CHARS),
      totalChars,
      totalBytes: countUtf8Bytes(content),
      totalLines: countPhysicalLines(content)
    })
  }
}
