import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

describe('Large Excel workflows', () => {
  it('excel-large-and-sparse', async () => {
    await runBackendCase({
      caseId: 'excel-large-and-sparse',
      evaluation: 'EV-AI-ENGINE-002',
      domain: 'ai',
      suite: 'engine',
      groups: ['excel'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description: '校验十万行交易汇总及边界格式对稀疏台账审核的影响。',
      execute: async (runtime) => {
        const ctx = runtime.createAiRunContext(),
          cwd = runtime.workspaceRoot
        const file = path.join(cwd, 'ledger.xlsx')
        const stream = new ExcelJS.stream.xlsx.WorkbookWriter({
          filename: path.join(cwd, '流水.xlsx')
        })
        const sheet = stream.addWorksheet('明细')
        sheet.addRow(['交易号', '金额', '成本']).commit()
        for (let i = 1; i <= 100000; i++) sheet.addRow([i, 3 * i, i]).commit()
        sheet.commit()
        await stream.commit()
        const sparse = new ExcelJS.Workbook()
        const summary = sparse.addWorksheet('总表')
        summary.getCell('A1').value = '余额'
        summary.getCell('B1').value = 0
        summary.getCell('XFD1048576').numFmt = '0.00%'
        await sparse.xlsx.writeFile(file)
        const bytes = await fs.readFile(file)
        await runDocumentScript(
          ctx,
          cwd,
          `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
let rows=0,total=0
for await(const [price,cost] of Workbook.scan('流水.xlsx',{sheet:'明细',fromRow:2,columns:'B:C'})){
  total+=price-cost
  rows++
}
assert.equal(rows,100000)
assert.equal(total,100000*100001)
const book=await Workbook.open('ledger.xlsx')
book.sheets.get(1).cell('B1').value=total
await book.save()`
        )
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(1)
        const review = new ExcelJS.Workbook()
        await review.xlsx.readFile(records[0].previewPath!)
        const result = review.getWorksheet('总表')!
        expect(result.getCell('B1').value).toBe(10000100000)
        expect(result.getCell('B1').border?.top?.color?.argb).toBe('FF22A06B')
        expect(result.getCell('XFD1048576').numFmt).toBe('0.00%')
        expect(result.getCell('XFD1048576').border?.top).toBeUndefined()
        expect(result.getCell('A1').border?.top).toBeUndefined()
        const reverted = await runtime.aiFileChangeService.revertRecord({
          changeId: records[0].id
        })
        expect(reverted.success).toBe(true)
        expect((await fs.readFile(file)).equals(bytes)).toBe(true)
      },
      assert: async () => {}
    })
  }, 90000)
})
