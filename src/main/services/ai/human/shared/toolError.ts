const diagnostic = (value: unknown): string | undefined =>
  typeof value === 'string' && value.trim() ? value : undefined

/** Error payloads and thrown values cross tool/runtime boundaries. */
export const readToolErrorMessage = (value: unknown): string | undefined => {
  if (typeof value === 'string') return diagnostic(value)
  if (!value || typeof value !== 'object') return undefined
  const error = 'error' in value ? value.error : undefined
  const message = 'message' in value ? value.message : undefined
  return diagnostic(error) || diagnostic(message)
}

export const resolveToolErrorMessage = (toolName: string, value?: unknown): string =>
  readToolErrorMessage(value) ||
  (toolName.trim() ? `工具 ${toolName} 调用失败。` : '工具调用失败。')
