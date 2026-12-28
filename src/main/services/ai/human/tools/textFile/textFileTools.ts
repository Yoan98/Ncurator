import type { TextFileReadOutput } from './outputTypes'
import { bindTool } from '../utils/bindTool'
import { applyUniqueTextEdits } from '../../../../../utils/textEdits'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { StructuredToolInterface } from '@langchain/core/tools'
import type { AiToolCallResult, JsonObject } from '../../../../../../shared/types'
import type { WorkspaceCapabilityBuildInput } from '../types'
import {
  countUnicodeCharacters,
  TOOL_RESULT_SPILL_MAX_CHARS
} from '../../shared/toolResultPersistence'
import {
  numberFileLine,
  renderFileEnvelope,
  formatReadRangeFooter
} from '../../shared/renderFamilies/envelope'
import { wrapModelTextLines } from '../../shared/renderFamilies/shared'
import { withToolLifecycle } from '../utils/lifecycle'
import { createToolEventEmitter } from '../utils/toolEvents'
import {
  TEXT_FILE_READ_MAX_LINE_CHARS,
  TEXT_FILE_READ_MAX_LINES,
  type FileWriteInput,
  type FileEditInput,
  type FileReadInput
} from './toolSchemas'
import {
  calculateBufferChecksum,
  decodeTextFile,
  encodeTextFile,
  normalizeToLf,
  resolveSafeTextFilePath,
  withTextFileMutationQueue
} from './textFileUtils'

type TextFileToolFailure = Error & {
  resultData?: JsonObject
}

type MatchedReplacement = {
  start: number
  end: number
  newText: string
  editIndex?: number
}

const toToolResult = (input: {
  toolName: string
  ok: boolean
  data: AiToolCallResult['data']
}): AiToolCallResult => ({
  toolName: input.toolName,
  ok: input.ok,
  data: input.data
})

const safeEmitActivity = (
  input: WorkspaceCapabilityBuildInput,
  activity: Parameters<WorkspaceCapabilityBuildInput['emitActivity']>[0]
): void => {
  try {
    input.emitActivity(activity)
  } catch {
    // Activity events must not change the file operation result.
  }
}

const findAllOccurrences = (content: string, search: string): number[] => {
  const matches: number[] = []
  let offset = 0
  while (offset <= content.length - search.length) {
    const match = content.indexOf(search, offset)
    if (match < 0) break
    matches.push(match)
    offset = match + search.length
  }
  return matches
}

const applyReplacements = (content: string, replacements: MatchedReplacement[]): string => {
  let next = content
  for (const replacement of replacements.slice().sort((left, right) => right.start - left.start)) {
    next = `${next.slice(0, replacement.start)}${replacement.newText}${next.slice(replacement.end)}`
  }
  return next
}

const applyUniqueEdits = (
  content: string,
  edits: FileEditInput['edits'],
  sourcePath: string
): { content: string; changeCount: number } => {
  return { content: applyUniqueTextEdits(content, edits, sourcePath), changeCount: edits.length }
}

const applyReplaceAll = (input: {
  content: string
  oldText: string
  newText: string
  sourcePath: string
}): { content: string; changeCount: number } => {
  const oldText = normalizeToLf(input.oldText)
  const newText = normalizeToLf(input.newText)
  if (oldText === newText) throw new Error(`未对 ${input.sourcePath} 作出任何更改。`)
  const matches = findAllOccurrences(input.content, oldText)
  if (matches.length === 0) {
    throw new Error(
      `在 ${input.sourcePath} 中找不到指定的 oldText。请使用文件原文，不要包含 file_read 仅用于展示的行号。`
    )
  }
  const replacements = matches.map((start) => ({
    start,
    end: start + oldText.length,
    newText
  }))
  return {
    content: applyReplacements(input.content, replacements),
    changeCount: matches.length
  }
}

const ensureCreateTargetAvailable = async (sourcePath: string): Promise<void> => {
  try {
    await fs.lstat(sourcePath)
    throw new Error(`无法创建 ${sourcePath}，文件已存在。`)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
}

const editTextFile = async (
  buildInput: WorkspaceCapabilityBuildInput,
  args: FileWriteInput | FileEditInput
) => {
  const allowMissing = 'mode' in args && args.mode === 'create'
  const sourcePath = await resolveSafeTextFilePath({
    sourcePath: args.sourcePath,
    allowMissing
  })

  return await withTextFileMutationQueue(sourcePath, async () => {
    let beforeBuffer: Buffer | undefined
    let beforeChecksum: string | undefined
    let beforeNormalized = ''
    let afterNormalized = ''
    let afterBuffer: Buffer
    let changeCount = 1

    if (allowMissing) {
      await fs.mkdir(path.dirname(sourcePath), { recursive: true })
      await resolveSafeTextFilePath({
        sourcePath: args.sourcePath,
        allowMissing: true
      })
      await ensureCreateTargetAvailable(sourcePath)
      afterNormalized = normalizeToLf(args.content)
      afterBuffer = Buffer.from(args.content, 'utf-8')
    } else {
      await resolveSafeTextFilePath({
        sourcePath: args.sourcePath,
        allowMissing: false
      })
      beforeBuffer = await fs.readFile(sourcePath)
      beforeChecksum = calculateBufferChecksum(beforeBuffer)
      const decoded = decodeTextFile(beforeBuffer, args.sourcePath)
      beforeNormalized = decoded.normalizedContent

      if ('mode' in args) {
        afterNormalized = normalizeToLf(args.content)
        changeCount = 1
      } else if (args.match !== 'all') {
        const applied = applyUniqueEdits(beforeNormalized, args.edits, args.sourcePath)
        afterNormalized = applied.content
        changeCount = applied.changeCount
      } else {
        const applied = applyReplaceAll({
          content: beforeNormalized,
          oldText: args.edits[0]!.oldText,
          newText: args.edits[0]!.newText,
          sourcePath: args.sourcePath
        })
        afterNormalized = applied.content
        changeCount = applied.changeCount
      }

      afterBuffer = encodeTextFile({
        normalizedContent: afterNormalized,
        lineEnding: decoded.lineEnding,
        bom: decoded.bom
      })
      if (beforeBuffer.equals(afterBuffer))
        throw new Error(`未对 ${args.sourcePath} 作出任何更改。`)
    }

    if (afterNormalized.includes('\0')) {
      throw new Error(`无法写入 ${args.sourcePath}，不支持二进制文本。`)
    }

    await buildInput.ctx.writeFileChange({
      sourcePath,
      buffer: afterBuffer,
      capability: 'text_file',
      expectedChecksum: beforeChecksum,
      created: allowMissing
    })
    return { changeCount }
  })
}

const truncateTextFileLine = (value: string): string => {
  const characters = Array.from(value.slice(0, 2 * TEXT_FILE_READ_MAX_LINE_CHARS + 1))
  if (characters.length <= TEXT_FILE_READ_MAX_LINE_CHARS) return value
  return `${characters.slice(0, TEXT_FILE_READ_MAX_LINE_CHARS).join('')}...（本行已截断至 ${TEXT_FILE_READ_MAX_LINE_CHARS} 个字符）`
}

const readTextFile = async (args: FileReadInput): Promise<TextFileReadOutput> => {
  const sourcePath = await resolveSafeTextFilePath({
    sourcePath: args.sourcePath,
    allowMissing: false
  })
  const decoded = decodeTextFile(await fs.readFile(sourcePath), args.sourcePath)

  const lines = decoded.normalizedContent.split('\n')
  const totalLines = lines.length
  const startLine = args.startLine || 1
  if (startLine > totalLines) {
    throw new Error(`startLine ${startLine} 超出 ${args.sourcePath} 的范围（共 ${totalLines} 行）`)
  }
  const requestedEndLine = Math.min(
    totalLines,
    startLine + (args.lineCount || TEXT_FILE_READ_MAX_LINES) - 1
  )
  // 按渲染后的路径、行号和长行换行计算字符数。页尾取决于实际结束行，最后再为它腾出空间。
  const envelope = renderFileEnvelope({ path: args.sourcePath, type: 'text', bodyLines: [] })
  let remaining = TOOL_RESULT_SPILL_MAX_CHARS - countUnicodeCharacters(envelope)
  const selected: string[] = []
  const lineSizes: number[] = []
  for (let n = startLine; n <= requestedEndLine; n++) {
    const line = truncateTextFileLine(lines[n - 1])
    const size = countUnicodeCharacters(wrapModelTextLines(numberFileLine(line, n))) + 1
    if (size > remaining) break
    selected.push(line)
    lineSizes.push(size)
    remaining -= size
  }

  while (selected.length) {
    const endLine = startLine + selected.length - 1
    const range = {
      startLine,
      endLine,
      totalLines,
      ...(endLine < totalLines ? { nextStartLine: endLine + 1 } : {}),
      ...(endLine < requestedEndLine ? { outputLimit: TOOL_RESULT_SPILL_MAX_CHARS } : {})
    }
    if (countUnicodeCharacters(formatReadRangeFooter(range)) + 1 <= remaining) {
      return { ...range, content: selected.join('\n') }
    }
    selected.pop()
    remaining += lineSizes[selected.length]
  }
  throw new Error('文件路径和首行内容超出输出上限。')
}

export const buildTextFileCapabilityTools = (
  buildInput: WorkspaceCapabilityBuildInput
): { tools: StructuredToolInterface[] } => {
  const toolEvents = createToolEventEmitter({
    ctx: buildInput.ctx,
    runId: buildInput.runId,
    taskId: buildInput.taskId
  })

  // Activity 的 actionType 是内部稳定键，保留 text_file_*；模型可见工具名已改为 file_*。
  const fileRead = bindTool('file_read', {
    execute: async (args, toolName) => {
      safeEmitActivity(buildInput, {
        actionType: 'text_file_read',
        status: 'started',
        summary: args.sourcePath
      })
      return await withToolLifecycle({
        emitter: toolEvents,
        toolName,
        args,
        execute: async (session) => {
          const payload = await readTextFile(args)
          session.succeed(toToolResult({ toolName, ok: true, data: payload }))
          safeEmitActivity(buildInput, {
            actionType: 'text_file_read',
            status: 'completed',
            summary: args.sourcePath
          })
          return payload
        },
        onError: (error, session) => {
          const failure = error as TextFileToolFailure
          session.fail(
            error.message,
            toToolResult({
              toolName,
              ok: false,
              data: failure.resultData || { error: error.message }
            })
          )
          safeEmitActivity(buildInput, {
            actionType: 'text_file_read',
            status: 'failed',
            summary: error.message
          })
        }
      })
    }
  })

  const mutate = async (args: FileEditInput | FileWriteInput) => {
    const actionType = 'text_file_edit'
    const summary = args.sourcePath
    safeEmitActivity(buildInput, { actionType, status: 'started', summary })
    try {
      const result = await editTextFile(buildInput, args)
      safeEmitActivity(buildInput, { actionType, status: 'completed', summary })
      return result
    } catch (error) {
      safeEmitActivity(buildInput, {
        actionType,
        status: 'failed',
        summary: error instanceof Error ? error.message : summary
      })
      throw error
    }
  }

  return {
    tools: [
      fileRead,
      bindTool('file_write', {
        emitter: toolEvents,
        execute: mutate
      }),
      bindTool('file_edit', {
        emitter: toolEvents,
        execute: mutate
      })
    ]
  }
}
