import { loadExcelPreview } from '../../../../../../src/shared/excelWorkbook'
import { exportExcelEdits } from '../../../../../../src/main/services/files/ExcelWorkbookEdit'
import JSZip from 'jszip'
import fs from 'node:fs/promises'
import path from 'node:path'
import { it, expect } from 'vitest'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
it('excel-report-objects', async () => {
  await runBackendCase({
    caseId: 'excel-report-objects',
    evaluation: 'EV-AI-ENGINE-002',
    domain: 'ai',
    suite: 'engine',
    groups: ['excel'],
    harnessMode: 'engine-real',
    fixtures: [],
    runMode: 'single',
    description: '报告排序、复制、筛选、打印与图表',
    execute: async (runtime) => {
      const ctx = runtime.createAiRunContext()
      await runDocumentScript(
        ctx,
        runtime.workspaceRoot,
        `import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {Workbook} from '@ncurator/excel'
const book=Workbook.create(),sheet=book.sheets.add('Data')
sheet.range('A1:B3').values=[['Site','Qty'],['B',5],['A',8]]
sheet.cell('B2').numberFormat='0.00'
sheet.range('A2:B3').sort(2,'desc')
sheet.range('A2:B3').copyTo('D2')
sheet.cell('C2').formula='=B2+1'
sheet.cell('F2').formula='=B2+$B$2'
sheet.range('F2').copyTo('F3')
sheet.autoFilter='A1:C3'
sheet.cell('A1').comment={author:'QA',text:'header'}
sheet.cell('B1').hyperlink='https://example.org/'
sheet.printArea='A1:E3'
sheet.setPrintLayout({orientation:'landscape',fitToWidth:1})
const temp=book.sheets.add('Temp')
temp.delete()
const backup=sheet.duplicate('Backup')
backup.hidden=true
const report=book.sheets.add('Summary')
report.addPivot({name:'BySite',source:{sheet:'Data',ref:'A1:B3'},anchor:'A1',rows:['Site'],grandTotalCaption:'合计',values:[{field:'Qty',aggregate:'sum'}]})
sheet.range('H1:J3').values=[['站点','状态','数量'],['Grand Total','完成',2],['甲','取消',3]]
report.addPivot({name:'Matrix',source:{sheet:'Data',ref:'H1:J3'},anchor:'A7',rows:['站点'],columns:['状态'],values:[{field:'数量',aggregate:'sum'}]})
assert.equal(report.cell('D8').value,'Grand Total')
assert.equal(report.cell('A11').value,'Grand Total')
sheet.range('B2:B3').addValidation({type:'whole',operator:'greaterThan',formula1:'0'})
sheet.range('B2:B3').addConditionalFormat('=B2>6',{fill:'#334455'})
sheet.addChart({kind:'pie',at:'G2',categories:'Data!A2:A3',series:[{name:'Qty',values:'Data!B2:B3'}]})
sheet.addChart({kind:'scatter',at:'G20',categories:'Data!B2:B3',series:[{name:'Qty',values:'Data!E2:E3'}]})
sheet.addChart({kind:'column',at:'G42',categories:'Data!A2:A3',series:[{name:'Qty',values:'Data!B2:B3'},{name:'Expected',kind:'line',values:'Data!E2:E3'}]})
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64')
sheet.addImage(png,{at:'F7',widthPx:10,heightPx:10})
await book.saveAs('report.xlsx')
const pending=Workbook.open('report.xlsx')
assert.throws(()=>pending.sheets,{code:'MISSING_AWAIT',details:{property:'sheets',relatedApi:'Workbook.open',expected:'await'}})
const [result]=await Promise.all([pending]),data=result.sheets.get(1)
assert.equal(result.sheets.get('Backup').hidden,true)
assert.deepEqual(data.range('D2:E3').values,[['A',8],['B',5]])
assert.equal(data.cell('B3').numberFormat,'0.00')
assert.equal(data.cell('C2').formula,'=B2+1')
assert.equal(data.cell('F3').formula,'=B3+$B$2')
assert.equal(data.cell('A1').comment.text,'header')
assert.equal(data.cell('B1').hyperlink,'https://example.org/')
assert.equal(data.autoFilter,'A1:C3')
assert.equal(data.printArea,'A1:E3')
assert.equal(data.charts.length,3)
assert.deepEqual(data.charts[2].series.map(s=>s.kind),['column','line'])
assert.equal(data.charts[1].series[0].kind,'scatter')
assert.deepEqual(Buffer.from(data.imageBytes(1)),png)
data.replaceImage(1,png)
data.deleteDrawing('image',1)
assert.equal(data.imageCount,0)
data.addImage(png,{at:'F7',widthPx:10,heightPx:10})
assert.equal(data.validations[0].formula1,'0')
assert.equal(data.conditionalFormats[0].formulas[0],'B2>6')
const summary=result.sheets.get('Summary')
assert.equal(summary.pivotTables[0].name,'BySite')
assert.equal(summary.pivotTables[0].grandTotalCaption,'合计')
data.cell('B3').value=9
summary.refreshPivot('BySite')
assert.equal(summary.cell('B4').value,17)
assert.equal(summary.cell('A4').value,'合计')
assert.throws(()=>summary.refreshPivot('Matrix',{grandTotalCaption:' '}),{code:'INVALID_PIVOT'})
summary.refreshPivot('Matrix',{grandTotalCaption:'总计 & "汇总"'})
assert.equal(summary.cell('D8').value,'总计 & "汇总"')
assert.equal(summary.cell('A11').value,'总计 & "汇总"')
assert.ok(summary.range('A9:A10').values.flat().includes('Grand Total'))
await result.save()
const reopened=await Workbook.open('report.xlsx')
assert.equal(reopened.sheets.get(2).cell('B3').value,5)
const matrix=reopened.sheets.get('Summary')
assert.equal(matrix.pivotTables[1].grandTotalCaption,'总计 & "汇总"')
reopened.sheets.get('Data').cell('J2').value=7
matrix.refreshPivot('Matrix')
assert.equal(matrix.cell('D11').value,10)
assert.equal(matrix.cell('A11').value,'总计 & "汇总"')
matrix.refreshPivot('Matrix',{grandTotalCaption:null})
assert.equal(matrix.cell('D8').value,'Grand Total')
`,
        120000
      )
      const records = await ctx.finalizeRunFileChanges()
      expect(records.map((r) => r.fileName)).toEqual(['report.xlsx'])
      expect(records[0].error).toBeUndefined()
      const original = await fs.readFile(path.join(runtime.workspaceRoot, 'report.xlsx'))
      const { data: before } = await loadExcelPreview(original, 'report.xlsx')
      const next = structuredClone(before)
      next.sheets[next.sheetOrder[0]].cellData![1][1].v = 35
      const output = await exportExcelEdits(original, before, next)
      const { data: preview } = await loadExcelPreview(output, 'report.xlsx')
      expect(preview.sheets[preview.sheetOrder[0]].cellData![1][1].v).toBe(35)
      const zip = await JSZip.loadAsync(output)
      expect(zip.file(/^xl\/charts\/chart\d+\.xml$/)).toHaveLength(3)
      expect(zip.file(/^xl\/media\/[^/]+$/)).toHaveLength(1)
      expect(await zip.file(/^xl\/(?:comments\/)?comments\d+\.xml$/)[0].async('text')).toContain(
        'header'
      )
      expect(await zip.file('xl/charts/chart1.xml')!.async('text')).toContain('>35<')
      expect(await zip.file('xl/worksheets/sheet1.xml')!.async('text')).toContain('landscape')
      expect(await zip.file('xl/pivotTables/pivotTable1.xml')!.async('text')).toContain('BySite')
      expect(await zip.file('xl/pivotTables/pivotTable2.xml')!.async('text')).toContain(
        'grandTotalCaption="总计 &amp; &quot;汇总&quot;"'
      )
      expect(await zip.file('xl/charts/chart1.xml')!.async('text')).toContain('pieChart')
    },
    assert: async () => {}
  })
}, 180000)
