import fs from 'node:fs/promises'
import { it, expect } from 'vitest'
import ExcelJS from 'exceljs'
import { Workbook } from '../../../../../src/main/services/documentEngines/excel'
import { runDocumentScript } from '../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import { officeInput, verifyOfficeInput } from '../../../../harness/backend/officeSamples'
import { checkQuote } from '../../../../harness/backend/officeStudy'

it('excel-wps-quote-roundtrip', async () => {
  const name = 'quote.xlsx',
    source = await officeInput(name),
    retail = await officeInput('retail.xlsx')
  await runBackendCase({
    caseId: 'excel-wps-quote-roundtrip',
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
      verifyOfficeInput(name, bytes)
      verifyOfficeInput('retail.xlsx', await fs.readFile(runtime.getFixtureWorkspacePath(retail)))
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
      for (const [i, price] of [1280, 1460].entries()) {
        await runDocumentScript(
          ctx,
          runtime.workspaceRoot,
          `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
const book=await Workbook.open('quote.xlsx')
const tab=book.sheets.get('厨房设备报价清单')
tab.cell('G3').value=${price}
await book.save()
assert.equal(tab.cell('H3').value,${2 * price})
assert.equal(tab.cell('H4').value,0)
assert.ok(tab.cell('I3').formula.includes('DISPIMG'))
`
        )
        await checkQuote(
          new Map([[name, await fs.readFile(file)]]),
          i + 1,
          new Map([[name, bytes]])
        )
      }
      const records = await ctx.finalizeRunFileChanges()
      expect(records).toHaveLength(1)
      expect(records[0].status).toBe('applied')
      const view = new ExcelJS.Workbook()
      await view.xlsx.readFile(records[0].previewPath!)
      expect(view.getWorksheet('厨房设备报价清单')!.getCell('G3').value).toBe(1460)
      const reverted = await runtime.docxApplyService.fileChanges.revertRecord({
        changeId: records[0].id
      })
      expect(reverted.success).toBe(true)
      expect((await fs.readFile(file)).equals(bytes)).toBe(true)
      const scan = await runDocumentScript(
        ctx,
        runtime.workspaceRoot,
        `import {Workbook} from '@ncurator/excel'
import assert from 'node:assert/strict'
const started=performance.now()
let count=0
const total={France:[0,0],Germany:[0,0],Portugal:[0,0]}
for await(const [qty,,,,country] of Workbook.scan('retail.xlsx',{sheet:'Online Retail',columns:'D:H',fromRow:2})){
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
      runtime.recordEvent({ type: 'step', name: 'retail-scan', status: 'ok', message: scan.trim() })
    },
    assert: async () => {}
  })
}, 300000)
