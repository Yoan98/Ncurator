import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { describe, it } from 'vitest'
import { createHandNode } from '../../../../../../src/main/services/ai/human/node/handNode'
import { ensureToolsetTools } from '../../../../../../src/main/services/ai/human/node/toolsetLoadingNode/toolsetLoader'
import { createHumanRuntimeCache } from '../../../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { createInitialHumanState } from '../../../../../../src/main/services/ai/human/state/schema'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

describe('ai tool hand excel backend', () => {
  it('hand-excel-read-write-read', async () => {
    await runBackendCase({
      caseId: 'hand-excel-read-write-read',
      evaluation: 'EV-AI-TOOL-003',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: '验证 hand 顺序执行 Excel 读取、写入和复读。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const workbook = new ExcelJS.Workbook()
        workbook.addWorksheet('Data').addRows([
          ['Item', 'Amount'],
          ['A', 12]
        ])
        await fs.writeFile(
          path.join(runtime.workspaceRoot, 'hand-report.xlsx'),
          Buffer.from(await workbook.xlsx.writeBuffer())
        )

        const ctx = runtime.createAiRunContext({ executionPermission: 'full_access' })
        const cache = createHumanRuntimeCache()
        ensureToolsetTools({
          cache,
          ctx,
          runId: runtime.runId,
          taskId: runtime.taskId,
          toolsetId: 'terminal'
        })
        let state = createInitialHumanState({
          taskId: runtime.taskId,
          userInput: '把 Data 工作表中 A 的金额更新为 20，并确认结果。'
        })
        const hand = createHandNode({ ctx, cache })
        const results = []
        const steps = ['console.log(c.value)', 'c.value=20;await b.save()', 'console.log(c.value)']
        for (const [i, operation] of steps.entries()) {
          state = await hand({
            ...state,
            execution: {
              ...state.execution,
              pendingRound: {
                thought: { text: '读取、更新并复读工作簿' },
                nextAction: {
                  action: 'hand',
                  calls: [
                    {
                      toolCallId: 'call-' + i,
                      toolName: 'terminal_run',
                      args: {
                        workdir: runtime.workspaceRoot,
                        maxWaitSeconds: 30,
                        command: `ncurator-excel run -e "import {Workbook} from '@ncurator/excel';const b=await Workbook.open('hand-report.xlsx');const c=b.sheets.get('Data').cell('B2');${operation}"`
                      }
                    }
                  ]
                }
              }
            }
          })
          results.push(...(state.execution.lastToolResults || []))
        }
        return results
      },
      assert: async (results, runtime) => {
        runtime.assertThat(
          results.length === 3 &&
            results.every(
              (item) => item.toolName === 'terminal_run' && item.ok && item.data.exitCode === 0
            ) &&
            String(results[0].data.output).trim() === '12' &&
            String(results[2].data.output).trim() === '20',
          {
            name: 'hand-excel-serial-chain',
            message: 'hand 应按顺序完成 Excel 读取、写入和复读，且复读可见新值。',
            data: results
          }
        )
      }
    })
  })
})
