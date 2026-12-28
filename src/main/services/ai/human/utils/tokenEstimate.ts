// Model-facing text budgets. Storage sizes, image limits and terminal cursors use their native units.
const BYTES_PER_TOKEN = 4
export const TOOL_RESULT_MAX_TOKENS = 10_000
export const estimateTextTokens = (text: string): number =>
  Math.ceil(Buffer.byteLength(text, 'utf8') / BYTES_PER_TOKEN)

// Buffer.write stops before a partial UTF-8 character. Bound the temporary buffer even for huge logs.
export function takeTokenPrefix(text: string, tokens: number): string {
  if (tokens <= 0) return ''
  const limit = tokens * BYTES_PER_TOKEN
  if (text.length <= limit && Buffer.byteLength(text) <= limit) return text
  const buffer = Buffer.allocUnsafe(limit)
  const written = buffer.write(text, 0, limit, 'utf8')
  return buffer.toString('utf8', 0, written)
}

export function truncateMiddle(
  text: string,
  tokens: number,
  marker = '\n… [中间内容已省略] …\n'
): string {
  if (estimateTextTokens(text) <= tokens) return text
  const remaining = tokens * BYTES_PER_TOKEN - Buffer.byteLength(marker)
  if (remaining < 2) return takeTokenPrefix(marker, tokens)
  const left = Math.floor(remaining / 2)
  const head = Buffer.allocUnsafe(left)
  const written = head.write(text)
  const right = remaining - left
  const end = Buffer.from(text.slice(-right - 1))
  let start = end.length - right
  while ((end[start] & 0xc0) === 0x80) start++
  return head.toString('utf8', 0, written) + marker + end.toString('utf8', start)
}
