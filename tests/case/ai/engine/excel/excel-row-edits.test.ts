import { describe, it, expect } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import ExcelJS from 'exceljs'
import { runDocumentScript } from '../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'

async function read(file: string) {
  const book = new ExcelJS.Workbook()
  await book.xlsx.readFile(file)
  return book
}

describe('AI Excel SDK', () => {
  it('excel-row-edits', async () => {
    await runBackendCase({
      caseId: 'excel-row-edits',
      domain: 'ai',
      suite: 'engine',
      groups: ['excel'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description: '插删行后重开，验证原生引用、两次脚本的同一份审核和回退。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const file = path.join(cwd, '报价.xlsx')
        const original = new ExcelJS.Workbook()
        const lines = original.addWorksheet('报价 明细')
        lines.addRows([
          ['货品', '金额'],
          ['甲', 10],
          ['乙', 20],
          ['丙', 30],
          ['丁', 40]
        ])
        lines.getCell('B5').dataValidation = {
          type: 'whole',
          operator: 'greaterThan',
          formulae: [0]
        }
        original.definedNames.add("'报价 明细'!$B$5", 'lastPrice')
        original.addWorksheet('汇总').getCell('A1').value = {
          formula: "SUM('报价 明细'!$B$2:$B$5)",
          result: 100
        }
        await original.xlsx.writeFile(file)
        const bytes = await fs.readFile(file)
        const ctx = runtime.createAiRunContext()
        const script = (code: string) =>
          runDocumentScript(
            ctx,
            cwd,
            `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
const book=await Workbook.open('报价.xlsx')
const sheet=book.sheets.get('报价 明细')
const total=book.sheets.get('汇总').cell('A1')
` + code
          )
        await script(`
const area=sheet.range('A2:B5')
const item=sheet.cell('B3')
sheet.insertRows(3)
assert.equal(area.address,'A2:B6')
assert.equal(item.value,20)
sheet.range('A3:B3').values=[['新增',15]]
assert.equal(total.formula,"=SUM('报价 明细'!$B$2:$B$6)")
await book.save()
assert.equal(total.value,115)`)
        const expanded = await read(file)
        expect(expanded.definedNames.getRanges('lastPrice').ranges).toEqual(["'报价 明细'!$B$6"])
        expect(expanded.worksheets[0].getCell('B6').dataValidation).toMatchObject({ type: 'whole' })
        expect(expanded.worksheets[1].getCell('A1').value).toMatchObject({ result: 115 })
        await script(`
const removed=sheet.cell('A5'), price=sheet.cell('B6')
const gone=sheet.range('A5:B5'), area=sheet.range('A5:B6')
sheet.deleteRows(5)
assert.equal(area.address,'A5:B5')
assert.throws(()=>removed.value='替换',{code:'DELETED_OBJECT'})
assert.throws(()=>gone.values,{code:'DELETED_OBJECT'})
assert.equal(price.value,40)
await book.save()
price.value=44
assert.equal(total.calculationState,'pending')
await book.save()`)
        const final = await read(file)
        expect(final.worksheets[1].getCell('A1').value).toEqual({
          formula: "SUM('报价 明细'!$B$2:$B$5)",
          result: 89
        })
        expect(final.definedNames.getRanges('lastPrice').ranges).toEqual(["'报价 明细'!$B$5"])
        expect(final.worksheets[0].getCell('B5').dataValidation).toMatchObject({ type: 'whole' })
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(1)
        const review = (await read(records[0].previewPath!)).worksheets[0]
        expect([2, 3, 4, 5, 6].map((i) => review.getCell('A' + i).value)).toEqual([
          '甲',
          '新增',
          '乙',
          '丙',
          '丁'
        ])
        expect(review.getCell('B4').border?.top).toBeUndefined()
        expect(review.getCell('B3').border.top?.color?.argb).toBe('FF22A06B')
        expect(review.getCell('B5').border.top?.color?.argb).toBe('FFD14343')
        expect(review.getCell('B6').value).toBe(44)
        const reverted = await runtime.docxApplyService.fileChanges.revertRecord({
          changeId: records[0].id
        })
        expect(reverted.success).toBe(true)
        expect(await fs.readFile(file)).toEqual(bytes)
      },
      assert: async () => {}
    })
  })
})
