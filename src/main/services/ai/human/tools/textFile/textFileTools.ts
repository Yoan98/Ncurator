import { applyUniqueTextEdits } from '../../../../../utils/textEdits'
import fs from 'node:fs/promises'
import path from 'node:path'
import { tool, type StructuredToolInterface } from '@langchain/core/tools'
import type {
  AiFileChangeRecord,
  AiToolCallResult,
  IpcJsonObject,
  JsonObject
} from '../../../../../../shared/types'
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
  TEXT_FILE_EDIT_TOOL_SPEC,
  TEXT_FILE_READ_MAX_LINE_CHARS,
  TEXT_FILE_READ_MAX_LINES,
  TEXT_FILE_READ_TOOL_SPEC,
  type FileEditInput,
  type FileReadInput,
  type FileReadOutput
} from './toolSpecs'
import {
  calculateBufferChecksum,
  decodeTextFile,
  encodeTextFile,
  normalizeToLf,
  resolveSafeTextFilePath,
  withTextFileMutationQueue
} from './textFileUtils'
import { buildTextFileSearchTool } from './textFileSearch'

type TextFileToolFailure = Error & {
  resultData?: JsonObject
}

type AppliedEdit = {
  message: string
  record?: AiFileChangeRecord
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
  edits: Extract<FileEditInput, { action: 'edit' }>['edits'],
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
  if (oldText === newText) throw new Error(`No changes were made to ${input.sourcePath}.`)
  const matches = findAllOccurrences(input.content, oldText)
  if (matches.length === 0) {
    throw new Error(
      `The specified oldText was not found in ${input.sourcePath}. Use the exact file text; line numbers from file_read are display-only and must not be included.`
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
    throw new Error(`Cannot create ${sourcePath}: the file already exists.`)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return
    throw error
  }
}

const buildEditMessage = (input: {
  action: FileEditInput['action']
  sourcePath: string
  changeCount: number
}): string => {
  if (input.action === 'create') return `已创建文件：${input.sourcePath}。`
  if (input.action === 'rewrite') return `已完整改写文件：${input.sourcePath}。`
  if (input.action === 'edit') {
    return `已在 ${input.sourcePath} 中应用 ${input.changeCount} 处修改。`
  }
  return `已在 ${input.sourcePath} 中替换 ${input.changeCount} 处内容。`
}

const editTextFile = async (
  buildInput: WorkspaceCapabilityBuildInput,
  args: FileEditInput
): Promise<AppliedEdit> => {
  const allowMissing = args.action === 'create'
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

    if (args.action === 'create') {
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

      if (args.action === 'rewrite') {
        afterNormalized = normalizeToLf(args.content)
        changeCount = 1
      } else if (args.action === 'edit') {
        const applied = applyUniqueEdits(beforeNormalized, args.edits, args.sourcePath)
        afterNormalized = applied.content
        changeCount = applied.changeCount
      } else {
        const applied = applyReplaceAll({
          content: beforeNormalized,
          oldText: args.oldText,
          newText: args.newText,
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
        throw new Error(`No changes were made to ${args.sourcePath}.`)
    }

    if (afterNormalized.includes('\0')) {
      throw new Error(`Cannot write ${args.sourcePath}: binary text is not supported.`)
    }

    const confirmed = await buildInput.ctx.writeFileChange({
      sourcePath,
      buffer: afterBuffer,
      capability: 'text_file',
      expectedChecksum: beforeChecksum,
      created: args.action === 'create'
    })
    return {
      message: buildEditMessage({ action: args.action, sourcePath: args.sourcePath, changeCount }),
      record: confirmed.record
    }
  })
}

const truncateTextFileLine = (value: string): string => {
  const characters = Array.from(value.slice(0, 2 * TEXT_FILE_READ_MAX_LINE_CHARS + 1))
  if (characters.length <= TEXT_FILE_READ_MAX_LINE_CHARS) return value
  return `${characters.slice(0, TEXT_FILE_READ_MAX_LINE_CHARS).join('')}... (line truncated to ${TEXT_FILE_READ_MAX_LINE_CHARS} characters)`
}

const readTextFile = async (args: FileReadInput): Promise<FileReadOutput> => {
  const sourcePath = await resolveSafeTextFilePath({
    sourcePath: args.sourcePath,
    allowMissing: false
  })
  const decoded = decodeTextFile(await fs.readFile(sourcePath), args.sourcePath)

  const lines = decoded.normalizedContent.split('\n')
  const totalLines = lines.length
  const startLine = args.startLine || 1
  if (startLine > totalLines) {
    throw new Error(
      `startLine ${startLine} is out of range for ${args.sourcePath} (${totalLines} lines)`
    )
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
  throw new Error('File path and first line exceed the output limit.')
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
  const fileRead = tool(
    async (rawArgs) => {
      const args = rawArgs as FileReadInput
      safeEmitActivity(buildInput, {
        actionType: 'text_file_read',
        status: 'started',
        summary: args.sourcePath
      })
      return await withToolLifecycle({
        emitter: toolEvents,
        toolName: TEXT_FILE_READ_TOOL_SPEC.name,
        args: args as IpcJsonObject,
        execute: async (session) => {
          const payload = await readTextFile(args)
          session.succeed(
            undefined,
            toToolResult({ toolName: TEXT_FILE_READ_TOOL_SPEC.name, ok: true, data: payload })
          )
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
            undefined,
            toToolResult({
              toolName: TEXT_FILE_READ_TOOL_SPEC.name,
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
    },
    {
      name: TEXT_FILE_READ_TOOL_SPEC.name,
      description: TEXT_FILE_READ_TOOL_SPEC.promptSpec.description,
      schema: TEXT_FILE_READ_TOOL_SPEC.inputSchema
    }
  )

  const fileEdit = tool(
    async (rawArgs) => {
      const args = rawArgs as FileEditInput
      safeEmitActivity(buildInput, {
        actionType: 'text_file_edit',
        status: 'started',
        summary: `${args.action}: ${args.sourcePath}`
      })
      return await withToolLifecycle({
        emitter: toolEvents,
        toolName: TEXT_FILE_EDIT_TOOL_SPEC.name,
        args: args as IpcJsonObject,
        execute: async (session) => {
          const applied = await editTextFile(buildInput, args)
          const payload = {}
          session.succeed(
            undefined,
            toToolResult({
              toolName: TEXT_FILE_EDIT_TOOL_SPEC.name,
              ok: true,
              data: payload
            })
          )
          safeEmitActivity(buildInput, {
            actionType: 'text_file_edit',
            status: 'completed',
            summary: applied.message
          })
          return applied.message
        },
        onError: (error, session) => {
          session.fail(
            error.message,
            undefined,
            toToolResult({
              toolName: TEXT_FILE_EDIT_TOOL_SPEC.name,
              ok: false,
              data: { error: error.message }
            })
          )
          safeEmitActivity(buildInput, {
            actionType: 'text_file_edit',
            status: 'failed',
            summary: error.message
          })
        }
      })
    },
    {
      name: TEXT_FILE_EDIT_TOOL_SPEC.name,
      description: TEXT_FILE_EDIT_TOOL_SPEC.promptSpec.description,
      schema: TEXT_FILE_EDIT_TOOL_SPEC.inputSchema
    }
  )

  return { tools: [fileRead, buildTextFileSearchTool(buildInput), fileEdit] }
}
