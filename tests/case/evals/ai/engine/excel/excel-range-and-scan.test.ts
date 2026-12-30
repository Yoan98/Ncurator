import { describe, it, expect } from 'vitest'
import path from 'node:path'
import fs from 'node:fs/promises'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { Workbook } from '../../../../../../src/main/services/documentEngines/excel'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

const fixture = 'tests/fixtures/workspace/经营周报.xlsx'
describe('AI Excel SDK', () => {
  it('excel-range-and-scan', async () => {
    await runBackendCase({
      caseId: 'excel-range-and-scan',
      evaluation: 'EV-AI-ENGINE-002',
      domain: 'ai',
      suite: 'engine',
      groups: ['excel'],
      harnessMode: 'engine-real',
      fixtures: [fixture],
      runMode: 'single',
      description: '用真实工作簿交叉检查流式读取，独立回读新建文件的公式及格式。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const input = runtime.getFixtureWorkspacePath(fixture)
        await fs.copyFile(input, path.join(cwd, 'orders.xlsx'))
        const source = new ExcelJS.Workbook()
        await source.xlsx.readFile(input)
        let rows = 0,
          total = 0
        source.getWorksheet('订单明细')!.eachRow((row, index) => {
          if (index <= 1) return
          rows++
          total += Number(row.getCell(4).value) - Number(row.getCell(5).value)
        })
        expect(rows).toBe(120)
        const ctx = runtime.createAiRunContext()
        await runDocumentScript(
          ctx,
          cwd,
          `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
let rows=0,total=0
for await(const row of Workbook.scan('orders.xlsx',{sheet:'订单明细',fromRow:2,columns:'D:E'})){
 assert.ok(Object.isFrozen(row))
 assert.equal(row.length,2)
 rows++
 total+=row[0]-row[1]
}
assert.equal(rows,${rows})
assert.equal(total,${total})
const book=Workbook.create()
const items=book.sheets.add('费用 计划')
const summary=book.sheets.add('汇总')
items.range('A1:B3').values=[['数量','金额'],[3,12],[4,20]]
summary.cell('A1').value=2
summary.cell('A2').value='=1+2'
summary.cell('A3').value=0.386
summary.cell('A3').numberFormat='0.00%'
assert.equal(summary.cell('A3').text,'38.60%')
assert.throws(()=>summary.cell(1,2),{code:'INVALID_ADDRESS',details:{parameter:'address',actual:1,expected:'A1',relatedApi:'Worksheet.cell'}})
assert.throws(()=>summary.range('not-a-range'),{code:'INVALID_ADDRESS',details:{parameter:'address',actual:'not-a-range',expected:'A1:B2',relatedApi:'Worksheet.range'}})
const area=summary.range('B2:C3')
area.fillFormula("='费用 计划'!A2*$A$1")
assert.equal(area.formulas[1][1],"='费用 计划'!B3*$A$1")
assert.throws(()=>area.texts,{code:'FORMULA_PENDING'})
assert.throws(()=>area.values,{code:'FORMULA_PENDING',details:{sheet:'汇总',address:'B2',calculationState:'pending',relatedApi:'Workbook.recalculate',snapshotApi:'Range.cells'}})
const snapshot=summary.range('A2:C3').cells
assert.ok(Object.isFrozen(snapshot)&&Object.isFrozen(snapshot[0])&&Object.isFrozen(snapshot[0][1]))
assert.deepEqual(snapshot[0][1],{address:'B2',value:null,formula:"='费用 计划'!A2*$A$1",numberFormat:'General',calculationState:'pending'})
assert.equal(snapshot[0][0].value,'=1+2')
assert.equal(snapshot[1][0].numberFormat,'0.00%')
assert.equal(snapshot[0][2].address,'C2')
area.setStyle({color:'CE2728',fill:'#FFF2CC',alignment:'right',bold:true,border:{color:'CDD2DE',style:'thin'}})
assert.throws(()=>area.setStyle({alignment:'left',border:{color:'red',style:'thin'},horizontal:'middle'}),e=>{
  assert.equal(e.code,'INVALID_STYLE')
  assert.equal(e.details.relatedApi,'CellStyle')
  assert.deepEqual(e.details.issues,[{parameter:'border.color',expected:'RRGGBB | #RRGGBB'},{parameter:'options',unsupported:['horizontal']}])
  return true
})
area.numberFormat='0.00'
summary.range('D2:D3').formulas=[['=B2+C2'],['=B3+C3']]
summary.range('A6:B6').merge()
summary.cell('A6').value='合计'
assert.throws(()=>summary.range('A6:B6').values=[['改动',2]],{code:'MERGED_CELL'})
assert.equal(summary.cell('A6').value,'合计')
assert.throws(()=>area.formulas=[['=1','=2'],['=3','bad']],{code:'INVALID_FORMULA'})
await book.recalculate()
assert.deepEqual(area.texts,[['6.00','24.00'],['8.00','40.00']])
assert.equal(snapshot[0][1].calculationState,'pending')
assert.equal(area.cells[0][1].value,24)
assert.equal(area.cells[0][1].calculationState,'calculated')
const errorBook=Workbook.create()
const rates=errorBook.sheets.add("本月'数据")
rates.cell('D3').formula='=1/0'
await errorBook.recalculate()
assert.equal(rates.range('C3:D3').cells[0][1].error,'#DIV/0!')
assert.throws(()=>rates.cell('D3').value,{code:'FORMULA_ERROR'})
assert.equal(summary.cell('D3').value,48)
items.cell('B3').value=30
assert.throws(()=>summary.cell('D3').text,{code:'FORMULA_PENDING'})
await book.saveAs('summary.xlsx')
assert.equal(summary.cell('D3').value,68)
const saved=await Workbook.open('summary.xlsx')
const sheet=saved.sheets.get('汇总')
assert.deepEqual(sheet.mergedRanges,['A6:B6'])
assert.equal(sheet.cell('A2').value,'=1+2')
assert.equal(sheet.cell('A2').formula,null)
assert.equal(sheet.cell('C3').numberFormat,'0.00')
`
        )
        const result = new ExcelJS.Workbook()
        const file = path.join(cwd, 'summary.xlsx')
        await result.xlsx.readFile(file)
        const inspected = await Workbook.open(file)
        const ref = inspected.rangeRef("'费用 计划'!$a$2:B3")
        const area = inspected.inspect(ref)
        expect(area).toMatchObject({ sheet: '费用 计划', address: 'A2:B3', rows: 2, columns: 2 })
        for (const input of ['A1', '汇总!XFE1', '汇总!A1048577', '汇总!A:B', '汇总!A1:B2,C3']) {
          expect(() => inspected.rangeRef(input)).toThrow(
            expect.objectContaining({ code: 'INVALID_ADDRESS' })
          )
        }
        expect(() => inspected.rangeRef('不存在!A1')).toThrow(
          expect.objectContaining({ code: 'SHEET_NOT_FOUND' })
        )
        const archive = await JSZip.loadAsync(await fs.readFile(file))
        expect(await archive.file('xl/styles.xml')!.async('string')).toMatch(
          /<cellStyle\b[^>]*name="Normal"/u
        )
        const summary = result.getWorksheet('汇总')!
        const styled = summary.getCell('C3')
        expect(styled.value).toEqual({ formula: "'费用 计划'!B3*$A$1", result: 60 })
        expect(styled.font.bold).toBe(true)
        expect(styled.alignment.horizontal).toBe('right')
        expect(styled.font.color?.argb).toBe('FFCE2728')
        expect(styled.border.bottom?.style).toBe('thin')
        expect(styled.fill).toMatchObject({ type: 'pattern', fgColor: { argb: 'FFFFF2CC' } })
        expect(styled.numFmt).toBe('0.00')
        expect(summary.getCell('A2').value).toBe('=1+2')
        expect(summary.getCell('B6').master.address).toBe('A6')
        const records = await ctx.finalizeRunFileChanges()
        expect(records.map((record) => record.fileName)).toEqual(['summary.xlsx'])
      },
      assert: async () => {}
    })
  })
})
