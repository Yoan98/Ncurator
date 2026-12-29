import { getPartnerToolResultDir } from '../../../../../../src/main/services/assets/WorkspaceAssetService'
import { textReadCommand } from '../../../../../harness/backend/aiToolHarness'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { createHumanTestRunner } from '../../../../../harness/backend/humanHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { buildCompleteTaskDecision } from '../testUtils'

describe('ai human mock-llm bounded text file reading', () => {
  it('human-tool-result-truncation-read', async () => {
    await runBackendCase({
      caseId: 'human-tool-result-truncation-read',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      description:
        '验证大文本读取返回中文分页和续读位置，同轮的小结果保持完整，不产生 toolresult 二次落盘。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const sourcePath = path.join(runtime.workspaceRoot, 'large.txt')
        const smallSourcePath = path.join(runtime.workspaceRoot, 'small.txt')
        const lines = Array.from(
          { length: 8_000 },
          (_, index) => `第 ${index + 1} 行内容用于验证按分页。${'补充'.repeat(10)}`
        )
        await fs.writeFile(sourcePath, lines.join('\n'), 'utf8')
        await fs.writeFile(smallSourcePath, 'SMALL_RESULT_REMAINS_COMPLETE', 'utf8')
        const terminalLogs = new Set<string>()
        let modelReceivedBothResults = false
        let modelContinuedByCursor = false

        const runner = createHumanTestRunner(runtime, {
          observeEvent: (event) => {
            if (event.type !== 'tool_call_result' || event.toolName !== 'terminal_run') return
            const data = event.result?.data
            if (
              data &&
              typeof data === 'object' &&
              'terminalId' in data &&
              typeof data.terminalId === 'string'
            ) {
              terminalLogs.add(path.join('terminal', `${data.terminalId}.log`))
            }
          },
          structuredOutputScript: {
            'human.brain': [
              {
                output: {
                  thought: { next: '同轮读取大小两个文件。' },
                  toolCalls: [
                    { name: 'terminal_run', args: { command: textReadCommand(sourcePath) } },
                    { name: 'terminal_run', args: { command: textReadCommand(smallSourcePath) } }
                  ]
                }
              },
              ({ user }) => {
                const terminalId = user.match(/\[terminalId: ([^\]]+)\]/)?.[1]
                modelReceivedBothResults =
                  !!terminalId &&
                  user.includes('SMALL_RESULT_REMAINS_COMPLETE') &&
                  user.includes('[hasMoreOutput: true]') &&
                  !user.includes('第 500 行')
                if (!terminalId) throw Error('missing terminalId')
                return {
                  thought: { next: '从返回的游标继续读取。' },
                  toolCalls: [
                    {
                      name: 'terminal_write_stdin',
                      args: { terminalId }
                    }
                  ]
                }
              },
              ({ user }) => {
                modelContinuedByCursor = user.includes('第 500 行')
                return buildCompleteTaskDecision({
                  summary: '已继续读取大文件。',
                  deliveryMarkdown: '大文件已按分页继续读取。'
                })
              }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '请读取 large.txt 的内容。'
        })
        const toolResultRoot = getPartnerToolResultDir(runner.ctx.partnerId)
        const toolResultEntries = await fs
          .readdir(toolResultRoot, { recursive: true })
          .catch((err: NodeJS.ErrnoException) => {
            if (err.code === 'ENOENT') return []
            throw err
          })
        // 长命令可留下本次会话的终端面板日志，分页结果本身不应再写入通用结果目录。
        const hasTerminalLog = toolResultEntries.some((entry) => terminalLogs.has(entry))
        const unexpectedEntries = toolResultEntries.filter(
          (entry) => !(entry === 'terminal' && hasTerminalLog) && !terminalLogs.has(entry)
        )
        return {
          output,
          modelReceivedBothResults,
          modelContinuedByCursor,
          toolResultEntries,
          unexpectedEntries
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.output.deliveryMarkdown.includes('按分页继续读取') &&
            result.modelReceivedBothResults &&
            result.modelContinuedByCursor,
          {
            name: 'human-bounded-text-file-continuation',
            message: '模型同轮收到完整小结果，并在使用终端会话续读后才看到第 500 行。',
            data: result
          }
        )
        runtime.assertThat(result.unexpectedEntries.length === 0, {
          name: 'human-bounded-text-file-no-duplicate-persistence',
          message: '除本轮终端面板日志外，没有额外落盘的工具结果。',
          data: result
        })
      }
    })
  })
})
