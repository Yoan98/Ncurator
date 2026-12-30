import { textReadCommand } from '../../../../../harness/backend/aiToolHarness'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import {
  createTerminalToolHarness,
  createTextFileToolHarness
} from '../../../../../harness/backend/aiToolHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

describe('ai tool text-file backend', () => {
  it('text-file-read-write-contract', async () => {
    await runBackendCase({
      caseId: 'text-file-read-write-contract',
      evaluation: 'EV-AI-TOOL-003',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['text-file'],
      description:
        '验证普通文本文件创建、范围读取、批量精确编辑、replaceAll、diff、修改记录和保存时生成的 diff 预览。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const harness = createTextFileToolHarness(runtime)
        const sourcePath = path.join(runtime.workspaceRoot, 'src', 'config.ts')
        const original = [
          'const OLD_API_URL = "https://a.example"',
          'const timeout = 1000',
          'const filler0 = 0',
          'const filler1 = 1',
          'const filler2 = 2',
          'const filler3 = 3',
          'const filler4 = 4',
          'const filler5 = 5',
          'const filler6 = 6',
          'const filler7 = 7',
          'export const fallback = OLD_API_URL',
          'const retries = 1'
        ].join('\n')
        await fs.mkdir(path.dirname(sourcePath), { recursive: true })
        await fs.writeFile(sourcePath, original, 'utf-8')
        await expect(
          harness.invoke('file_write', { sourcePath, mode: 'create', content: '不得覆盖' })
        ).rejects.toThrow('已存在')
        expect(await fs.readFile(sourcePath, 'utf8')).toBe(original)
        const missing = path.join(runtime.workspaceRoot, 'missing.txt')
        await expect(
          harness.invoke('file_write', {
            sourcePath: missing,
            mode: 'rewrite',
            content: '不得新建'
          })
        ).rejects.toThrow()
        await expect(fs.stat(missing)).rejects.toMatchObject({ code: 'ENOENT' })
        const createResult = await harness.invoke<{ changeCount: number }>('file_write', {
          sourcePath: path.join(runtime.workspaceRoot, 'notes', 'generated.txt'),
          mode: 'create',
          content: 'generated\n'
        })
        const terminal = createTerminalToolHarness(runtime)
        const readResult = await terminal
          .invoke<{
            output: string
          }>('terminal_run', { command: textReadCommand(sourcePath, 2, 3) })
          .finally(() => terminal.release())
        const editResult = await harness.invoke<{ changeCount: number }>('file_edit', {
          sourcePath,

          edits: [
            { oldText: 'const timeout = 1000', newText: 'const timeout = 3000' },
            { oldText: 'const retries = 1', newText: 'const retries = 3' }
          ]
        })
        const replaceAllResult = await harness.invoke<{ changeCount: number }>('file_edit', {
          sourcePath,
          match: 'all',
          edits: [
            {
              oldText: 'OLD_API_URL',
              newText: 'API_BASE_URL'
            }
          ]
        })
        const finalContent = await fs.readFile(sourcePath, 'utf-8')
        const beforeClose = await harness.ctx.listFileChangeRecords({ runId: runtime.runId })
        await harness.ctx.finalizeRunFileChanges()
        const records = await harness.ctx.listFileChangeRecords({ runId: runtime.runId })
        const configRecord = records.find((record) => record.path === sourcePath)
        const textFileArtifacts = runtime.eventCollector
          .snapshot()
          .filter((event) => event.type === 'file_artifact' && event.capability === 'text_file')
        const configApplyIds = textFileArtifacts
          .filter((event) => event.path === sourcePath)
          .map((event) => event.applyId)

        return {
          createResult,
          readResult,
          editResult,
          replaceAllResult,
          finalContent,
          recordCount: records.length,
          configCapability: configRecord?.capability,
          configChangeCount: configRecord?.changeCount,
          hasEagerPreview: beforeClose.some((record) => Boolean(record.previewPath)),
          hasFinalPreview: Boolean(configRecord?.previewPath),
          fileArtifactCount: textFileArtifacts.length,
          configApplyIds
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.createResult.changeCount === 1 &&
            result.readResult.output.trim() === 'const timeout = 1000\nconst filler0 = 0' &&
            result.editResult.changeCount === 2 &&
            result.replaceAllResult.changeCount === 2 &&
            result.finalContent.includes('const API_BASE_URL') &&
            result.finalContent.includes('fallback = API_BASE_URL') &&
            result.finalContent.includes('timeout = 3000') &&
            result.finalContent.includes('retries = 3') &&
            result.recordCount === 2 &&
            result.configCapability === 'text_file' &&
            result.configChangeCount === 8 &&
            result.hasEagerPreview === false &&
            result.hasFinalPreview === true &&
            result.fileArtifactCount === 0 &&
            result.configApplyIds.length === 0 &&
            new Set(result.configApplyIds).size === 0,
          {
            name: 'text-file-read-write-result-and-diff',
            message: '文本工具应写入正确内容并保存修改元数据，主 run 收尾才生成 diff 预览。',
            data: result
          }
        )
      }
    })
  })

  it('text-file-atomic-guards-and-format-preservation', async () => {
    await runBackendCase({
      caseId: 'text-file-atomic-guards-and-format-preservation',
      evaluation: 'EV-AI-TOOL-003',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['text-file'],
      description: '验证多匹配保护、整批失败、replaceAll 非递归替换以及 BOM/CRLF 保持。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const harness = createTextFileToolHarness(runtime)
        const sourcePath = path.join(runtime.workspaceRoot, 'keywords.txt')
        const bom = Buffer.from([0xef, 0xbb, 0xbf])
        const originalBody = 'key=aa\r\nkey=aa\r\ntail=true\r\n'
        await fs.writeFile(sourcePath, Buffer.concat([bom, Buffer.from(originalBody)]))

        let duplicateError = ''
        try {
          await harness.invoke('file_edit', {
            sourcePath: path.join(runtime.workspaceRoot, 'keywords.txt'),

            edits: [{ oldText: 'key=aa', newText: 'key=bb' }]
          })
        } catch (error) {
          duplicateError = error instanceof Error ? error.message : String(error)
        }
        const afterFailedEdit = await fs.readFile(sourcePath)
        const replaceResult = await harness.invoke<{ changeCount: number }>('file_edit', {
          sourcePath: path.join(runtime.workspaceRoot, 'keywords.txt'),
          match: 'all',
          edits: [
            {
              oldText: 'aa',
              newText: 'aaa'
            }
          ]
        })
        const afterReplace = await fs.readFile(sourcePath)
        let noMatchError = ''
        try {
          await harness.invoke('file_edit', {
            sourcePath: path.join(runtime.workspaceRoot, 'keywords.txt'),
            match: 'all',
            edits: [
              {
                oldText: 'missing',
                newText: 'value'
              }
            ]
          })
        } catch (error) {
          noMatchError = error instanceof Error ? error.message : String(error)
        }
        const afterNoMatch = await fs.readFile(sourcePath)
        const rewriteResult = await harness.invoke<{ changeCount: number }>('file_write', {
          sourcePath: path.join(runtime.workspaceRoot, 'keywords.txt'),
          mode: 'rewrite',
          content: 'first\nsecond\n'
        })
        const afterRewrite = await fs.readFile(sourcePath)

        return {
          duplicateError,
          unchangedAfterFailedEdit: afterFailedEdit.equals(
            Buffer.concat([bom, Buffer.from(originalBody)])
          ),
          replaceResult,
          hasBom: afterReplace.subarray(0, 3).equals(bom),
          preservedCrlf:
            afterReplace.subarray(3).toString('utf-8') === 'key=aaa\r\nkey=aaa\r\ntail=true\r\n',
          noMatchError,
          unchangedAfterNoMatch: afterNoMatch.equals(afterReplace),
          rewriteResult,
          rewritePreservedFormat:
            afterRewrite.subarray(0, 3).equals(bom) &&
            afterRewrite.subarray(3).toString('utf-8') === 'first\r\nsecond\r\n'
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.duplicateError.includes('匹配了 2 处') &&
            result.duplicateError.includes('请补充更多上下文') &&
            result.unchangedAfterFailedEdit &&
            result.replaceResult.changeCount === 2 &&
            result.hasBom &&
            result.preservedCrlf &&
            result.noMatchError.includes('找不到指定的 oldText') &&
            result.noMatchError.includes('文件原文') &&
            result.unchangedAfterNoMatch &&
            result.rewriteResult.changeCount === 1 &&
            result.rewritePreservedFormat,
          {
            name: 'text-file-atomic-guard-and-format-preservation',
            message: '歧义编辑和无匹配 replaceAll 应整批失败，成功替换不得递归并应保留 BOM/CRLF。',
            data: result
          }
        )
      }
    })
  })
})
