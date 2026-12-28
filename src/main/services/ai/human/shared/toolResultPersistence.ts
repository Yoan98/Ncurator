import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import type { AiRunContext } from '../../types'
import { getPartnerToolResultDir } from '../../../assets/WorkspaceAssetService'

import { estimateTextTokens, TOOL_RESULT_MAX_TOKENS, truncateMiddle } from '../utils/tokenEstimate'

export const countPhysicalLines = (value: string): number => {
  const newline = /\r\n|\r|\n/gu
  let lines = 1
  while (newline.test(value)) lines++
  return lines
}

export function buildTruncatedToolResultMessage(content: string, filePath: string): string {
  const header = [
    '结果过长，无法完整显示。',
    `完整结果：${filePath}`,
    '如需更多内容，请通过终端按范围读取。',
    `大小：约 ${estimateTextTokens(content)} tokens，共 ${countPhysicalLines(content)} 行。`,
    ''
  ].join('\n')
  return header + truncateMiddle(content, TOOL_RESULT_MAX_TOKENS - estimateTextTokens(header))
}

const getResultRef = (toolCallId: string): string =>
  toolCallId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 64)

const resolvePersistedDir = (ctx: AiRunContext): string =>
  path.join(getPartnerToolResultDir(ctx.partnerId), ctx.runId)

export const persistToolResult = async (input: {
  ctx: AiRunContext
  toolCallId: string
  content: string
}): Promise<string> => {
  const directoryPath = resolvePersistedDir(input.ctx)
  const resultRef = getResultRef(input.toolCallId)
  const filePath = path.join(directoryPath, `${resultRef}-${randomUUID()}.txt`)
  await fs.mkdir(directoryPath, { recursive: true })
  await fs.writeFile(filePath, input.content, { encoding: 'utf8', flag: 'wx' })
  return filePath
}
