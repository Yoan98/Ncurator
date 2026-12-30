import { createHash } from 'node:crypto'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

describe('Linked Excel content', () => {
  it('excel-linked-register', async () => {
    await runBackendCase({
      caseId: 'excel-linked-register',
      evaluation: 'EV-AI-ENGINE-002',
      domain: 'ai',
      suite: 'engine',
      groups: ['excel'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description:
        '清单跨工作表改名、插列、删除、移动并重算，复核表格、图表关联、数据验证、条件格式及历史审核。',
      execute: async (runtime) => {
        const ctx = runtime.createAiRunContext(),
          cwd = runtime.workspaceRoot
        const file = path.join(cwd, 'fees.xlsx')
        await runDocumentScript(
          ctx,
          cwd,
          `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
const book=Workbook.create(),sheet=book.sheets.add('费用 明细'),summary=book.sheets.add('汇总')
sheet.range('A1:B4').values=[['分类','金额'],['甲',10],['乙',20],['丙',30]]
sheet.addTable('Payments','A1:B4','TableStyleMedium2')
sheet.setColumnWidth('B',24)
summary.setColumnWidth(2,18)
summary.setColumnWidth('aa',16)
sheet.setRowHeight(2,22)
sheet.freezePanes='B2'
sheet.range('B2:B4').addValidation({type:'whole',operator:'between',formula1:'0',formula2:'100',allowBlank:true})
sheet.range('B2:B4').addConditionalFormat('=B2>15',{fill:'#FFEEEE'})
book.defineName('FeeTotal','费用 明细','B2:B4')
summary.range('A1:A4').formulas=[["=SUM('费用 明细'!$B$2:B4)"],['=SUM(FeeTotal)'],['=SUM(Payments[金额])'],['="费用 明细!B2"']]
summary.addChart({kind:'column',title:'费用',at:'C2',categories:"'费用 明细'!A2:A4",series:[{name:'金额',values:"'费用 明细'!B2:B4"}]})
summary.addChart({kind:'line',title:'趋势',at:'C24',categories:"'费用 明细'!A2:A4",series:[{name:'金额',values:"'费用 明细'!B2:B4"}]})
summary.autoFilter='A1:A4'
summary.addImage(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),{at:'G10',widthPx:24,heightPx:24})
await book.saveAs('fees.xlsx')
assert.deepEqual(summary.range('A1:A3').values,[[60],[60],[60]])
const changed=await Workbook.open('fees.xlsx')
const items=changed.sheets.get(1),board=changed.sheets.get(2)
assert.throws(()=>changed.sheets.get(0),{code:'INVALID_INDEX',details:{parameter:'nameOrIndex',actual:0,min:1,max:2}})
assert.equal(board.imageCount,1)
assert.equal(board.chartCount,2)
assert.deepEqual((await changed.check()).chartSeries,{checked:2,unchecked:0})
assert.equal(board.charts[0].series[0].values,"'费用 明细'!$B$2:$B$4")
assert.deepEqual(items.tables,[{name:'Payments',address:'A1:B4'}])
const cost=items.cell('B2')
assert.throws(()=>items.insertColumns(2),{code:'UNSUPPORTED_STRUCTURE_EDIT'})
assert.equal(cost.address,'B2')
items.insertColumns(1,2)
const removed=items.cell('A1')
items.deleteColumns(1)
assert.throws(()=>removed.address,{code:'DELETED_OBJECT'})
items.name="项目'预算"
assert.equal(cost.address,'C2')
cost.value=40
board.moveTo(1)
const original=board.charts[0]
assert.equal(original.title,'费用')
board.setChartLabels(original.index,{title:'净费用',seriesNames:['净金额']})
assert.equal(original.title,'费用')
await changed.save()
assert.deepEqual(board.range('A1:A3').values,[[90],[90],[90]])
assert.equal(board.cell('A4').formula,'="费用 明细!B2"')
const after = await Workbook.open('fees.xlsx')
assert.deepEqual((await after.check()).issues,[])
assert.equal(after.sheets.get(1).charts[0].title,'净费用')
assert.equal(after.sheets.get(1).charts[0].series[0].name,'净金额')
assert.equal(after.sheets.get(1).charts[1].title,'趋势')
assert.equal(after.sheets.get(1).charts[1].series[0].values,"'项目''预算'!$C$2:$C$4")
assert.equal(items.freezePanes,'C2')
assert.equal(items.tables[0].address,'B1:C4')
`
        )
        const book = new ExcelJS.Workbook()
        await book.xlsx.readFile(file)
        const [summary, sheet] = book.worksheets
        expect(summary.name).toBe('汇总')
        expect(sheet.name).toBe("项目'预算")
        expect(summary.getCell('A1').formula).toBe("SUM('项目''预算'!$C$2:C4)")
        expect(summary.getCell('A2').formula).toBe('SUM(FeeTotal)')
        expect(summary.getCell('A3').formula).toBe('SUM(Payments[金额])')
        for (let i = 1; i <= 3; i++) expect(summary.getCell('A' + i).result).toBe(90)
        expect(sheet.getCell('C2').dataValidation.type).toBe('whole')
        expect(sheet.getColumn(3).width).toBe(24)
        expect(summary.getColumn(2).width).toBe(18)
        expect(summary.getColumn(27).width).toBe(16)
        expect(sheet.getRow(2).height).toBe(22)
        expect(summary.getImages()).toHaveLength(1)
        const zip = await JSZip.loadAsync(await fs.readFile(file))
        const xml = async (name: string) =>
          (await zip.file(name)!.async('text')).replaceAll('&apos;', "'")
        const sheetXml = await xml('xl/worksheets/sheet2.xml')
        expect(sheetXml).toContain('sqref="C2:C4"')
        expect(sheetXml).toContain('C2&gt;15')
        expect(await xml('xl/workbook.xml')).toContain("'项目''预算'!$C$2:$C$4")
        expect(await xml('xl/tables/table1.xml')).toContain('ref="B1:C4"')
        const chart = await xml('xl/charts/chart1.xml')
        expect(chart).toContain("'项目''预算'!$C$2:$C$4")
        expect(chart).toContain('>40<')
        expect(chart).toContain('>净费用<')
        expect(chart).toContain('>净金额<')
        expect(chart).not.toContain('>10<')
        expect(chart).toMatch(/<c:spPr><a:solidFill><a:srgbClr val="[A-F0-9]{6}"/)
        const line = await xml('xl/charts/chart2.xml')
        expect(line).toMatch(/<c:spPr><a:ln [^>]*><a:solidFill><a:srgbClr val="[A-F0-9]{6}"/)
        expect(line).toContain("'项目''预算'!$C$2:$C$4")
        // Inject an outdated local value and a genuinely external series.
        // Only the former can be recomputed from the workbook.
        const sample = path.join(cwd, 'cache.xlsx')
        const chartPath = 'xl/charts/chart1.xml'
        const linePath = 'xl/charts/chart2.xml'
        zip.file(chartPath, chart.replace('>40<', '>999<'))
        zip.file(
          linePath,
          line
            .replace("'项目''预算'!$C$2:$C$4", "'[Archive.xlsx]Data'!$C$2:$C$4")
            .replace('>40<', '>777<')
        )
        await fs.writeFile(sample, await zip.generateAsync({ type: 'nodebuffer' }))
        await runDocumentScript(
          ctx,
          cwd,
          `import assert from 'node:assert/strict'
import {Workbook} from '@ncurator/excel'
const book=await Workbook.open('cache.xlsx')
const report=await book.check()
assert.deepEqual(report.chartSeries,{checked:1,unchecked:1})
assert.deepEqual(report.issues.map(i=>[i.code,i.chart,i.series]),[['CHART_STALE_CACHE',1,1]])
book.sheets.get(2).cell('C2').value=41
await book.save()
const reopened=await Workbook.open('cache.xlsx')
assert.deepEqual((await reopened.check()).issues,[])
`
        )
        const fixed = await JSZip.loadAsync(await fs.readFile(sample))
        expect(await fixed.file(chartPath)!.async('string')).toContain('>41<')
        const external = await fixed.file(linePath)!.async('string')
        expect(external).toContain('[Archive.xlsx]Data')
        expect(external).toContain('>777<')
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(2)
        expect(records.every((record) => record.status === 'applied')).toBe(true)
        const review = new ExcelJS.Workbook()
        await review.xlsx.readFile(
          records.find((record) => record.fileName === 'fees.xlsx')!.previewPath!
        )
        const record = records.find((record) => record.fileName === 'fees.xlsx')!
        expect(record.afterChecksum).toBe(
          createHash('sha256')
            .update(await fs.readFile(file))
            .digest('hex')
        )
        const reviewed = review.getWorksheet('汇总')!
        for (let i = 1; i <= 3; i++) expect(reviewed.getCell('A' + i).result).toBe(90)
      },
      assert: async () => {}
    })
  }, 90000)
})
