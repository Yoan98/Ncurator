import type { JsonObject, JsonValue } from '../../../../../shared/types'
import type { ToolCallResult } from '../types'
import { readToolErrorMessage, resolveToolErrorMessage } from './toolError'

const isJsonObject = (value: JsonValue | undefined): value is JsonObject =>
  Boolean(value && typeof value === 'object' && !Array.isArray(value))

export const buildToolCallDisplayText = (result: Pick<ToolCallResult, 'toolName' | 'ok'>): string =>
  `调用工具 ${result.toolName}（${result.ok ? '成功' : '失败'}）`

export const resolveToolResultErrorText = (
  result: Pick<ToolCallResult, 'toolName' | 'data'>
): string => {
  const data = result.data
  const error = readToolErrorMessage(data)
  if (error) return error
  const output = isJsonObject(data)
    ? readToolErrorMessage(data.output) ||
      readToolErrorMessage(data.stdout) ||
      readToolErrorMessage(data.stderr)
    : undefined
  return resolveToolErrorMessage(result.toolName, output)
}
