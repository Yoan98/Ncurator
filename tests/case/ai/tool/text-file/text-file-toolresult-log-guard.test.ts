import fs from 'node:fs/promises'
import path from 'node:path'
import { buildModelToolResultDelivery } from '../../../../../src/main/services/ai/human/shared/modelToolResult'
import {
  countUnicodeCharacters,
  TOOL_RESULT_SPILL_MAX_CHARS
} from '../../../../../src/main/services/ai/human/shared/toolResultPersistence'
import type { TextFileReadOutput as ReadResult } from '../../../../../src/main/services/ai/human/tools/textFile/outputTypes'
import { describe, it } from 'vitest'
import { createTextFileToolHarness } from '../../../../harness/backend/aiToolHarness'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import {
  TEXT_FILE_READ_MAX_LINE_CHARS,
  TEXT_FILE_READ_MAX_LINES
} from '../../../../../src/main/services/ai/human/tools/textFile/toolSpecs'

describe('ai tool text-file bounded line reader', () => {
  it('text-file-bounded-line-window', async () => {
    await runBackendCase({
      caseId: 'text-file-bounded-line-window',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['text-file'],
      description: '验证 file_read 的 2000 行、渲染字符预算、长行裁剪和 startLine 续读契约。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const harness = createTextFileToolHarness(runtime)
        const sourcePath = path.join(runtime.workspaceRoot, 'large-&-result.txt')
        const sourceLines = Array.from(
          { length: 3_000 },
          (_, index) => `line-${index + 1}-${'内容'.repeat(20)}`
        )
        await fs.writeFile(sourcePath, sourceLines.join('\n'), 'utf8')

        const deliver = async (sourcePath: string, data: ReadResult) => {
          const result = await buildModelToolResultDelivery({
            ctx: harness.ctx,
            toolCallId: `read-${data.startLine}`,
            args: { sourcePath },
            result: { toolName: 'file_read', ok: true, data }
          })
          if (!result.ok) throw new Error(result.content)
          return result.content
        }
        const first = await harness.invoke<ReadResult>('file_read', { sourcePath })
        const second = await harness.invoke<ReadResult>('file_read', {
          sourcePath,
          startLine: first.nextStartLine
        })

        const manyShortLinesPath = path.join(runtime.workspaceRoot, 'many-short-lines.txt')
        await fs.writeFile(manyShortLinesPath, Array(2_500).fill('x').join('\n'), 'utf8')
        const lineLimited = await harness.invoke<ReadResult>('file_read', {
          sourcePath: manyShortLinesPath
        })

        const longLinePath = path.join(runtime.workspaceRoot, 'long-line.txt')
        await fs.writeFile(
          longLinePath,
          `${'a'.repeat(TEXT_FILE_READ_MAX_LINE_CHARS - 1)}😀尾部`,
          'utf8'
        )
        const longLine = await harness.invoke<ReadResult>('file_read', {
          sourcePath: longLinePath
        })

        let excessiveLineCountError = ''
        try {
          await harness.invoke('file_read', {
            sourcePath,
            lineCount: TEXT_FILE_READ_MAX_LINES + 1
          })
        } catch (error) {
          excessiveLineCountError = error instanceof Error ? error.message : String(error)
        }

        const wrappedPath = path.join(runtime.workspaceRoot, 'wrapped-&-lines.txt')
        await fs.writeFile(wrappedPath, Array(32).fill('😀'.repeat(1999)).join('\n'))
        const wrapped = await harness.invoke<ReadResult>('file_read', {
          sourcePath: wrappedPath,
          lineCount: 32
        })
        const partial = await harness.invoke<ReadResult>('file_read', {
          sourcePath: wrappedPath,
          lineCount: 10
        })
        return {
          first,
          second,
          lineLimited,
          longLine,
          excessiveLineCountError,
          firstText: await deliver(sourcePath, first),
          shortText: await deliver(manyShortLinesPath, lineLimited),
          partialText: await deliver(wrappedPath, partial),
          wrappedText: await deliver(wrappedPath, wrapped)
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.first.startLine === 1 &&
            result.first.endLine < TEXT_FILE_READ_MAX_LINES &&
            result.first.nextStartLine === result.first.endLine + 1 &&
            Buffer.byteLength(result.first.content, 'utf8') > 51_200 &&
            result.firstText.includes('large-&amp;-result.txt') &&
            result.firstText.includes(
              `Output limited to 32000 characters. Use startLine=${result.first.nextStartLine}`
            ) &&
            result.shortText.includes('Showing lines 1-2000 of 2500. Use startLine=2001') &&
            result.partialText.includes('Showing lines 1-10 of 32. Use startLine=11') &&
            result.wrappedText.includes('Showing lines 1-15 of 32. Output limited') &&
            [result.firstText, result.shortText, result.wrappedText].every(
              (text) => countUnicodeCharacters(text) <= TOOL_RESULT_SPILL_MAX_CHARS
            ) &&
            result.second.startLine === result.first.nextStartLine &&
            result.second.endLine > result.second.startLine &&
            result.second.nextStartLine === result.second.endLine + 1 &&
            result.lineLimited.endLine === TEXT_FILE_READ_MAX_LINES &&
            result.lineLimited.nextStartLine === TEXT_FILE_READ_MAX_LINES + 1 &&
            result.longLine.content.includes('... (line truncated to 2000 characters)') &&
            result.longLine.content.includes('😀') &&
            !result.longLine.content.includes('�') &&
            result.excessiveLineCountError.length > 0,
          {
            name: 'text-file-bounded-line-window',
            message: '按行读取应在渲染字符预算内的完整行边界停止，可续读且不拆坏 Unicode。',
            data: {
              first: result.first,
              second: result.second,
              longLine: result.longLine,
              excessiveLineCountError: result.excessiveLineCountError
            }
          }
        )
      }
    })
  })
})
