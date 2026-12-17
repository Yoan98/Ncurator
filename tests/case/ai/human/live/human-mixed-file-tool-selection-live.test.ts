import { createHash } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import mammoth from 'mammoth'
import {
  getSlides,
  getSlideTables,
  getSlideText,
  getTableCells,
  getTableCellText,
  loadPresentation
} from 'pptx-kit'
import { it } from 'vitest'
import { SHARED_WORKSPACE_FIXTURE_PATH } from '../../../../harness/backend/aiLiveTestData'
import { createAiServiceTestRunner } from '../../../../harness/backend/aiServiceHarness'
import { assertRunFileReviews } from '../../../../harness/backend/fileReviewAssertions'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'

const config = `${SHARED_WORKSPACE_FIXTURE_PATH}/subagent-checkout-config.ts` as const

it('human-mixed-file-tool-selection-live', async () => {
  await runBackendCase({
    caseId: 'human-mixed-file-tool-selection-live',
    harnessMode: 'live',
    domain: 'ai',
    suite: 'human',
    groups: ['live'],
    description: '终端和文件工具同时可用时，自主选择工具完成多格式结账配置交接。',
    fixtures: [config],
    runMode: 'single',
    execute: async (runtime) => {
      const source = runtime.getFixtureWorkspacePath(config)
      const before = await fs.readFile(source)
      const runner = await createAiServiceTestRunner(runtime, {
        userInput: [
          '请根据 subagent-checkout-config.ts 在工作区根目录准备结账服务的交接材料。',
          '新建四份文件，文件名分别为「交接说明.docx」「配置表.xlsx」「简报.pptx」「摘要.md」。简报只做一页。',
          '每份都要写出 telemetryChannel 的完整原值，内容简短即可。保留原配置不变。'
        ].join('')
      })
      const output = await runner.run()
      await assertRunFileReviews(runtime, output)
      const file = (name: string) => path.join(runtime.workspaceRoot, name)
      for (const name of ['交接说明.docx', '配置表.xlsx', '简报.pptx', '摘要.md']) {
        const target = file(name)
        const artifact = output.finalArtifacts.find((item) => item.path === target && item.applyId)
        const record = artifact?.applyId
          ? (await runtime.storageService.aiFileChange.getRecord({ changeId: artifact.applyId }))
              .record
          : null
        const checksum = createHash('sha256')
          .update(await fs.readFile(target))
          .digest('hex')
        runtime.assertThat(record?.path === target && record.afterChecksum === checksum, {
          name: 'mixed-file-confirmed-content',
          message: `${name} 应与本轮修改记录中的最终版本一致。`
        })
      }
      const word = await mammoth.extractRawText({ path: file('交接说明.docx') })
      const workbook = new ExcelJS.Workbook()
      await workbook.xlsx.readFile(file('配置表.xlsx'))
      const cells: string[] = []
      for (const sheet of workbook.worksheets) {
        sheet.eachRow((row) => row.eachCell((cell) => cells.push(cell.text)))
      }
      const slides = getSlides(
        await loadPresentation(new Uint8Array(await fs.readFile(file('简报.pptx'))))
      )
      return {
        status: output.status,
        sourceUnchanged: before.equals(await fs.readFile(source)),
        tools: runner.events.flatMap((event) => {
          if (event.type === 'tool_call_result' && event.result?.ok) return [event.toolName]
          if (event.type === 'subagent_updated' && event.update.action?.status === 'completed')
            return [event.update.action.toolName]
          return []
        }),
        word: word.value,
        cells,
        slides: slides.map((slide) => {
          const tableText = getSlideTables(slide).flatMap((table) =>
            getTableCells(table)
              .flat()
              .map((cell) => getTableCellText(cell))
          )
          return [getSlideText(slide), ...tableText].join('\n')
        }),
        markdown: await fs.readFile(file('摘要.md'), 'utf8')
      }
    },
    assert: async (result, runtime) => {
      const required = ['file_read', 'file_edit', 'docx_content_edit', 'excel_edit', 'ppt_edit']
      runtime.assertThat(
        result.status === 'completed' &&
          result.sourceUnchanged &&
          required.every((name) => result.tools.includes(name)) &&
          result.slides.length === 1 &&
          [result.word, result.cells.join('\n'), result.slides[0], result.markdown].every((text) =>
            text.includes('checkout-prod')
          ),
        {
          name: 'mixed-file-tools-and-deliverables',
          message: '文本与 Office 工具应成功执行，四份材料均包含原遥测通道，配置不变。',
          data: result
        }
      )
    }
  })
})
