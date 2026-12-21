import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { createHumanTestRunner } from '../../../../harness/backend/humanHarness'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import { buildCompleteTaskDecision, buildLoadToolsetsDecision } from '../testUtils'

describe('ai human mock-llm text-file search', () => {
  it('human-text-file-search-locate-read', async () => {
    await runBackendCase({
      caseId: 'human-text-file-search-locate-read',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description: '验证终端搜索大文本后按命中行号读取下一行。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const sourcePath = path.join(runtime.workspaceRoot, 'large.txt')
        const lines = Array.from({ length: 8_000 }, (_, index) => '第 ' + (index + 1) + ' 行')
        lines[4999] = 'target-section'
        lines[5000] = '目标段落正文'
        const command =
          process.platform === 'win32'
            ? 'Select-String -LiteralPath large.txt -Pattern target-section -SimpleMatch -Encoding UTF8'
            : 'grep -nF target-section large.txt'
        await fs.writeFile(sourcePath, lines.join('\n'), 'utf8')
        let modelSearchedLog = false
        let modelReadLocatedSegment = false

        const runner = createHumanTestRunner(runtime, {
          structuredOutputScript: {
            'human.brain': [
              {
                output: buildLoadToolsetsDecision({
                  toolsetNames: ['text-file'],
                  summary: '学习文本读取能力'
                })
              },
              {
                output: {
                  thought: { next: '直接搜索目标行。' },
                  toolCalls: [
                    {
                      name: 'terminal_run',
                      args: { command, workdir: runtime.workspaceRoot }
                    }
                  ]
                }
              },
              ({ user }) => {
                const line = Number(/(\d+):target-section/.exec(user)?.[1])
                modelSearchedLog = line === 5000
                return {
                  thought: { next: '按命中行号精确读取。' },
                  toolCalls: [
                    {
                      name: 'file_read',
                      args: {
                        sourcePath,
                        startLine: line + 1,
                        lineCount: 1
                      }
                    }
                  ]
                }
              },
              ({ user }) => {
                modelReadLocatedSegment = user.includes('目标段落正文')
                return buildCompleteTaskDecision({
                  summary: '已定位并读取目标内容。',
                  deliveryMarkdown: '已读取目标段落正文。'
                })
              }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '请读取 large.txt 中 target-section 标记的下一行。'
        })
        return {
          output,
          modelSearchedLog,
          modelReadLocatedSegment
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.output.deliveryMarkdown.includes('目标段落正文') &&
            result.modelSearchedLog &&
            result.modelReadLocatedSegment,
          {
            name: 'human-text-file-search-locate-read-chain',
            message: '应通过终端定位行号，再用 startLine 精确读取下一行。',
            data: {
              modelSearchedLog: result.modelSearchedLog,
              modelReadLocatedSegment: result.modelReadLocatedSegment
            }
          }
        )
      }
    })
  })
})
