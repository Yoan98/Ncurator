import fs from 'node:fs/promises'
import { it, expect } from 'vitest'
import ExcelJS from 'exceljs'
import { loadExcelPreview } from '../../../../../../src/shared/excelWorkbook'
import { exportExcelEdits } from '../../../../../../src/main/services/files/ExcelWorkbookEdit'
import JSZip from 'jszip'
import { Workbook } from '../../../../../../src/main/services/documentEngines/excel'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { checkQuote } from '../../../../../harness/backend/officeFiles'

it('excel-wps-quote-roundtrip', async () => {
  const name = 'quote.xlsx',
    source = 'tests/fixtures/workspace/采购/quote.xlsx',
    retail = 'tests/fixtures/workspace/财务/retail.xlsx'
  await runBackendCase({
    caseId: 'excel-wps-quote-roundtrip',
    evaluation: 'EV-AI-ENGINE-002',
    domain: 'ai',
    suite: 'engine',
    groups: ['office'],
    harnessMode: 'engine-real',
    runMode: 'single',
    fixtures: [source, retail],
    description: '验证采购清单内嵌图片、共享公式、预览、回退和零售明细全量扫描。',
    execute: async (runtime) => {
      const file = runtime.getFixtureWorkspacePath(source),
        bytes = await fs.readFile(file)
      const ctx = runtime.createAiRunContext()
      const original = await Workbook.open(file)
      const ref = original.rangeRef('厨房设备报价清单!A1:I12')
      const area = original.inspect(ref)
      if (!('cells' in area) || !area.cells) throw Error('missing range cells')
      expect(area.shownRange).toBe('A1:I4')
      expect(area.cells[2][1].value).toBe('双星洗碗池柜')
      expect(area.cells[3][1].value).toBe('挂墙电热开水器')
      expect(area.cells[2][7].calculationState).toBe('pending')
      expect(area.cells[2][8].formula).toContain('DISPIMG')
      const originalImages = (await JSZip.loadAsync(bytes))
        .file(/^xl\/media\/.+/u)
        .map((p) => p.name)
        .sort()
      const { data: before } = await loadExcelPreview(bytes, name)
      const edited = structuredClone(before)
      const grid = Object.values(edited.sheets).find((s) => s.name === '厨房设备报价清单')!
      grid.cellData![2][6].v = 1280
      grid.cellData![2][7].v = 2560
      const output = await exportExcelEdits(bytes, before, edited)
      const { data: manual } = await loadExcelPreview(output, name)
      const row = manual.sheets[grid.id!].cellData![2]
      expect(row[6].v).toBe(1280)
      expect(row[7]).toMatchObject({ v: 2560, f: '=E3*G3' })
      expect(row[8].f).toContain('DISPIMG')
      expect(
        (await JSZip.loadAsync(output))
          .file(/^xl\/media\/.+/)
          .map((e) => e.name)
          .sort()
      ).toEqual(originalImages)
      for (const price of [1280, 1460]) {
        await runDocumentScript(
          ctx,
          runtime.workspaceRoot,
          `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
const book=await Workbook.open('采购/quote.xlsx')
const tab=book.sheets.get('厨房设备报价清单')
tab.cell('G3').value=${price}
await book.save()
assert.equal(tab.cell('H3').value,${2 * price})
assert.equal(tab.cell('H4').value,0)
assert.ok(tab.cell('I3').formula.includes('DISPIMG'))
const check=await book.check()
assert.deepEqual(check.cellImages,{checked:33,unchecked:0})
assert.ok(check.issues.every(i=>i.code!=='MISSING_CELL_IMAGE'))
assert.throws(()=>tab.range('A3:I3').values,e=>e.details.relatedApi==='Range.cells')
tab.cell('I3').formula='=DISPIMG("missing",1)'
assert.ok((await book.check()).issues.some(i=>i.code==='MISSING_CELL_IMAGE' && i.address==='I3'))
`
        )
        const after = await JSZip.loadAsync(await fs.readFile(file))
        expect(
          after
            .file(/^xl\/media\/.+/u)
            .map((p) => p.name)
            .sort()
        ).toEqual(originalImages)
        const rels = await after.file('xl/drawings/_rels/drawing1.xml.rels')!.async('text')
        expect(rels.match(/Target="[^"]*image1.png"/gu)).toHaveLength(1)
        await checkQuote(
          new Map([[name, await fs.readFile(file)]]),
          price,
          new Map([[name, bytes]])
        )
      }
      const records = await ctx.finalizeRunFileChanges()
      expect(records).toHaveLength(1)
      expect(records[0].status).toBe('applied')
      const view = new ExcelJS.Workbook()
      await view.xlsx.readFile(records[0].previewPath!)
      expect(view.getWorksheet('厨房设备报价清单')!.getCell('G3').value).toBe(1460)
      const reverted = await runtime.aiFileChangeService.revertRecord({
        changeId: records[0].id
      })
      expect(reverted.success).toBe(true)
      expect((await fs.readFile(file)).equals(bytes)).toBe(true)
      const edit = runtime.createAiRunContext({ runId: runtime.runId + '-picture' })
      await runDocumentScript(
        edit,
        runtime.workspaceRoot,
        `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
const book=await Workbook.open('采购/quote.xlsx')
const tab=book.sheets.get('厨房设备报价清单')
const original=tab.imageBytes(2),replacement=book.sheets.get('厨房清单列表').imageBytes(1)
assert.deepEqual(tab.imageBytes(1),original)
assert.notDeepEqual(original,replacement)
tab.replaceImage(1,replacement)
await book.save()
const result=(await Workbook.open('采购/quote.xlsx')).sheets.get('厨房设备报价清单')
assert.deepEqual(result.imageBytes(1),replacement)
assert.deepEqual(result.imageBytes(2),original)`
      )
      const [picture] = await edit.finalizeRunFileChanges()
      expect(
        (await runtime.aiFileChangeService.revertRecord({ changeId: picture.id })).success
      ).toBe(true)
      expect((await fs.readFile(file)).equals(bytes)).toBe(true)
      const scan = await runDocumentScript(
        ctx,
        runtime.workspaceRoot,
        `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
const started=performance.now()
let count=0
const total={France:[0,0],Germany:[0,0],Portugal:[0,0]}
for await(const [qty,,,,country] of Workbook.scan('财务/retail.xlsx',{sheet:'Online Retail',columns:'D:H',fromRow:2})){
 count++
 if(!Object.hasOwn(total,country))continue
 total[country][0]+=Math.max(0,qty)
 total[country][1]+=qty
}
assert.equal(count,541909)
assert.deepEqual(total,{France:[112104,110480],Germany:[119263,117448],Portugal:[16258,16180]})
console.log(JSON.stringify({rows:count,elapsedMs:Math.round(performance.now()-started),peakKiB:process.resourceUsage().maxRSS}))`,
        180000
      )
      expect((await fs.readdir(runtime.workspaceRoot)).sort()).toEqual(['财务', '采购'])
      runtime.recordEvent({ type: 'step', name: 'retail-scan', status: 'ok', message: scan.trim() })
    },
    assert: async () => {}
  })
}, 300000)
