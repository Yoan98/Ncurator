import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AiRunContext } from '../../types'
import { getPartnerToolResultDir } from '../../../assets/WorkspaceAssetService'

export const TOOL_RESULT_SPILL_MAX_CHARS = 32_000
export const TOOL_RESULT_HEAD_MAX_CHARS = 6_000
export const TOOL_RESULT_TAIL_MAX_CHARS = 2_000

// A large result can be far bigger than the preview. Avoid materializing the whole string
// as an array of code points just to count it or extract either end.
export const countUnicodeCharacters = (value: string): number => {
  let count = 0
  for (let i = 0; i < value.length; i++) {
    if ((value.codePointAt(i) ?? 0) > 0xffff) i++
    count++
  }
  return count
}

export const sliceUnicodeCharacters = (value: string, maxChars: number): string =>
  Array.from(value.slice(0, 2 * maxChars))
    .slice(0, maxChars)
    .join('')

export const sliceUnicodeCharactersFromEnd = (value: string, maxChars: number): string =>
  maxChars > 0
    ? Array.from(value.slice(-2 * maxChars))
        .slice(-maxChars)
        .join('')
    : ''

export const countUtf8Bytes = (value: string): number => Buffer.byteLength(value, 'utf8')

export const countPhysicalLines = (value: string): number => {
  const newline = /\r\n|\r|\n/gu
  let lines = 1
  while (newline.test(value)) lines++
  return lines
}

export const buildTruncatedToolResultMessage = (input: {
  filePath: string
  head: string
  tail: string
  totalChars: number
  totalBytes: number
  totalLines: number
}): string =>
  [
    'Result too large to include inline.',
    `Full result: ${input.filePath}`,
    'Use file_read to read additional content as needed.',
    `Size: ${input.totalChars.toLocaleString('en-US')} characters; ${input.totalBytes.toLocaleString('en-US')} UTF-8 bytes; ${input.totalLines.toLocaleString('en-US')} lines.`,
    'Preview (head):',
    input.head,
    '... [content omitted] ...',
    'Preview (tail):',
    input.tail
  ].join('\n')

const getResultRef = (toolCallId: string): string =>
  path.basename(String(toolCallId || '').trim()).replace(/\.(?:json|log)$/i, '')

const resolvePersistedDir = (ctx: AiRunContext): string =>
  path.join(getPartnerToolResultDir(ctx.partnerId), ctx.runId)

export const persistToolResult = async (input: {
  ctx: AiRunContext
  toolCallId: string
  content: string
}): Promise<string> => {
  const directoryPath = resolvePersistedDir(input.ctx)
  const resultRef = getResultRef(input.toolCallId)
  const filePath = path.join(directoryPath, `${resultRef}.txt`)
  await fs.mkdir(directoryPath, { recursive: true })
  await fs.writeFile(filePath, input.content, 'utf8')
  return filePath
}
