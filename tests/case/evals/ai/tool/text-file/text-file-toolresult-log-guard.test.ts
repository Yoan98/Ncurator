import fs from 'node:fs/promises'
import path from 'node:path'
import { buildModelToolResultDelivery } from '../../../../../../src/main/services/ai/human/shared/modelToolResult'
import { estimateTextTokens } from '../../../../../../src/main/services/ai/human/utils/tokenEstimate'
import { describe, it } from 'vitest'
import {
  textReadCommand,
  createTerminalToolHarness
} from '../../../../../harness/backend/aiToolHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
describe('ai tool text-file bounded line reader', () => {
  it('text-file-bounded-line-window', async () => {
    await runBackendCase({
      caseId: 'text-file-bounded-line-window',
      evaluation: 'EV-AI-TOOL-003',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['text-file'],
      description: '验证终端多语言分页、状态开销与完整续读。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const terminal = createTerminalToolHarness(runtime)
        const sourcePath = path.join(runtime.workspaceRoot, 'large-&-result.txt')
        const source = 'a'.repeat(39487) + '😀中文'.repeat(8000) + 'END'
        await fs.writeFile(sourcePath, source)
        let terminalId = '',
          cursor = 0,
          combined = ''
        const costs: number[] = []
        try {
          for (;;) {
            const toolName = cursor ? 'terminal_write_stdin' : 'terminal_run'
            const args = cursor
              ? { terminalId, readEndPosition: cursor }
              : { command: textReadCommand(sourcePath) }
            const data = await terminal.invoke<{
              output: string
              readEndPosition: number
              hasMoreOutput: boolean
              terminalId: string
            }>(toolName, args)
            const page = await buildModelToolResultDelivery({
              ctx: terminal.ctx,
              toolCallId: 'page-' + cursor,
              args,
              result: { toolName, ok: true, data }
            })
            if (!page.ok || page.content.includes('完整结果：') || page.content.includes('�'))
              throw Error('invalid page')
            costs.push(estimateTextTokens(page.content))
            combined += data.output
            if (!data.hasMoreOutput) break
            if (data.readEndPosition <= cursor) throw Error('invalid cursor')
            terminalId = data.terminalId
            cursor = data.readEndPosition
          }
          return { complete: combined.trimEnd() === source, costs }
        } finally {
          await terminal.release()
        }
      },
      assert: async ({ complete, costs }, runtime) => {
        runtime.assertThat(complete && costs.length >= 3 && Math.max(...costs) <= 10000, {
          name: 'terminal-token-pages',
          message: '完整拼回所有页面，包含状态行的模型结果不超过 10,000 tokens。',
          data: { costs }
        })
      }
    })
  })
})
