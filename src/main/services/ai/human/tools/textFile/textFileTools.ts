import { bindTool } from '../utils/bindTool'
import { applyUniqueTextEdits } from '../../../../../utils/textEdits'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { StructuredToolInterface } from '@langchain/core/tools'
import type { WorkspaceCapabilityBuildInput } from '../types'
import { createToolEventEmitter } from '../utils/toolEvents'
import { type FileWriteInput, type FileEditInput } from './toolSchemas'
import {
  calculateBufferChecksum,
  decodeTextFile,
  encodeTextFile,
  normalizeToLf,
  resolveSafeTextFilePath,
  withTextFileMutationQueue
} from './textFileUtils'

type MatchedReplacement = {
  start: number
  end: number
  newText: string
  editIndex?: number
}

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
    throw new Error(`在 ${input.sourcePath} 中找不到指定的 oldText。请核对文件原文、空格和换行。`)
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

export const buildTextFileCapabilityTools = (
  buildInput: WorkspaceCapabilityBuildInput
): { tools: StructuredToolInterface[] } => {
  const toolEvents = createToolEventEmitter({
    ctx: buildInput.ctx,
    runId: buildInput.runId,
    taskId: buildInput.taskId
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
