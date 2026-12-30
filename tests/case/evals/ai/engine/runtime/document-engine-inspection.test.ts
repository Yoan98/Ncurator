import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { DocumentSelectionNode } from '../../../../../../src/shared/types'
import { prepareSelections } from '../../../../../../src/main/services/sourceScope/documentSelection'
import {
  buildReferenceScope,
  renderSelectedReferencesText
} from '../../../../../../src/main/services/ai/human/prompts/referenceScope'
import { createHash } from 'node:crypto'
import ExcelJS from 'exceljs'
import JSZip from 'jszip'
import * as ppt from '@office-kit/pptx'
import { DOMParser } from '@xmldom/xmldom'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

const inspectionNote = (i: number) =>
  i % 20 === 0
    ? '设备巡检 ' + i + '\n\t第一项\n第二项\n'
    : i % 20 === 1
      ? '示例标识 _x000A_ 保留'
      : '设备巡检记录 ' + i

describe('Cross-engine documents', () => {
  it('document-engine-inspection', async () => {
    await runBackendCase({
      caseId: 'document-engine-inspection',
      evaluation: 'EV-AI-ENGINE-007',
      domain: 'ai',
      suite: 'engine',
      groups: ['runtime'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description:
        '整理四轮设备巡检明细与重复表格，跨格式关联审核结果，独立检查每条巡检记录和原生交付文件。',
      execute: async (runtime) => {
        const ctx = runtime.createAiRunContext(),
          cwd = runtime.workspaceRoot
        const file = (name: string) => path.join(cwd, name)
        const source = new ExcelJS.Workbook()
        const list = source.addWorksheet('巡检明细')
        list.addRow(['编号', '现场说明', '完成', '轮次'])
        for (let i = 1; i <= 10000; i++)
          list.addRow([
            i,
            inspectionNote(i).replace('_x000A_', '_x005F_x000A_'),
            i % 5 ? 1 : 0,
            (i % 4) + 1
          ])
        list.getCell('F2').value = {
          richText: [{ text: '甲\n', font: { bold: true } }, { text: '乙\t丙' }]
        }
        list.getCell('B21').alignment = { wrapText: true }
        list.getCell('C2').dataValidation = { type: 'list', formulae: ['"0,1"'] }
        await source.xlsx.writeFile(file('register.xlsx'))
        const original = await fs.readFile(file('register.xlsx'))
        await runDocumentScript(
          ctx,
          cwd,
          `import assert from 'node:assert/strict'
import {Workbook} from '@ncurator/excel'
import {Document} from '@ncurator/word'
import {Presentation} from '@ncurator/ppt'
import {PDF} from '@ncurator/pdf'
const counts=[0,0,0,0]
for await(const [done,batch] of Workbook.scan('register.xlsx',{sheet:'巡检明细',columns:'C:D',fromRow:2})){
 counts[batch-1]+=done
}
assert.deepEqual(counts,[2000,2000,2000,2000])
const book=await Workbook.open('register.xlsx')
const items=book.sheets.get(1)
assert.equal(items.cell('B2').value,'示例标识 _x000A_ 保留')
items.cell('C10001').value=1
counts[0]++
const view=book.sheets.add('核验汇总')
view.range('A1:B1').values=[['状态','数量']]
view.cell('A2').value='完成'
view.cell('B2').formula="=SUM('巡检明细'!C2:C10001)"
await book.save()
const saved=await Workbook.open('register.xlsx')
assert.equal(saved.sheets.get(1).cell('B2').value,'示例标识 _x000A_ 保留')
const total=view.cell('B2').value
assert.equal(total,8001)
const doc=Document.create()
for(let i=1;i<=70;i++){
 doc.addParagraph('记录 '+i)
 doc.addTable([['轮次','复核意见'],...counts.map((n,j)=>[String(j+1),'待复核'])])
}
await doc.saveAs('records.docx')
const report=await Document.open('records.docx')
assert.equal(report.find('待复核').length,280)
report.tables[48].cell(2,2).text=String(counts[0])+' 项已完成'
report.addParagraph('完成 '+total+' 项')
await report.save()
const deck=Presentation.create(),slide=deck.slides.add()
slide.addTextBox('四轮现场核验',{x:32,y:28,width:600,height:48}).fontSize=26
slide.addTable([['状态','数量'],['已完成',String(total)]],{x:32,y:105,width:225,height:98})
const labels=['一轮','二轮','三轮','四轮']
slide.addChart({kind:'column',series:[{name:'已完成',values:counts,color:'#008577'}],categories:labels,dataLabels:{showValue:true,fontSize:12,bold:true,color:'#153245'},legend:'none',gapWidthPct:60,valueAxis:{min:0,max:2500,majorUnit:500},gridlines:true},{x:290,y:95,width:390,height:260})
await deck.saveAs('brief.pptx')
const pdf=PDF.create()
const page=pdf.pages.add({size:'A4'})
page.drawText('完成 '+total+' 项',{x:40,y:40,fontSize:20})
await pdf.saveAs('delivery.pdf')
await pdf.close()
`
        )
        const result = new ExcelJS.Workbook()
        await result.xlsx.readFile(file('register.xlsx'))
        const sheet = result.getWorksheet('巡检明细')!
        const actual = Array.from({ length: 10000 }, (_, i) => sheet.getCell('B' + (i + 2)).text)
        const expected = Array.from({ length: 10000 }, (_, i) => inspectionNote(i + 1))
        // Readers differ in the treatment of protected literal _xHHHH_ tokens.
        expect(actual.map((t) => t.replaceAll('_x005F_x000A_', '_x000A_'))).toEqual(expected)
        expect(sheet.getCell('F2').text).toEqual('甲\n乙\t丙')
        expect(sheet.getCell('B21').alignment.wrapText).toBe(true)
        expect(sheet.getCell('C2').dataValidation.type).toBe('list')
        expect(result.getWorksheet('核验汇总')!.getCell('B2').result).toBe(8001)
        const xml = await JSZip.loadAsync(await fs.readFile(file('records.docx')))
        const word = new DOMParser().parseFromString(
          await xml.file('word/document.xml')!.async('text'),
          'application/xml'
        )
        const tables = Array.from(word.getElementsByTagName('w:tbl'))
        expect(tables).toHaveLength(70)
        expect(tables[48].getElementsByTagName('w:tc')[3].textContent).toBe('2001 项已完成')
        expect(word.documentElement.textContent?.match(/待复核/g)).toHaveLength(279)
        const bytes = await fs.readFile(file('brief.pptx'))
        const [slide] = ppt.getSlides(await ppt.loadPresentation(bytes))
        const first = ppt.getSlideCharts(slide)[0].spec!
        expect(first.series[0]).toMatchObject({
          values: [2001, 2000, 2000, 2000],
          color: '#008577'
        })
        expect(first.dataLabels?.showValue).toBe(true)
        expect(ppt.getSlideTables(slide)).toHaveLength(1)
        expect((await JSZip.loadAsync(bytes)).file(/^ppt\/embeddings\/.*\.xlsx$/)).toHaveLength(1)
        const { PDFDocument } = await import('mupdf')
        const pdf = new PDFDocument(await fs.readFile(file('delivery.pdf')))
        expect(pdf.loadPage(0).toStructuredText('').asText()).toContain('8001')
        pdf.destroy()
        const slideId = ppt.getSlidePartName(slide)
        const base = {
          kind: 'document_selection' as const,
          children: [],
          contextBefore: '',
          contextAfter: ''
        }
        const nodes: DocumentSelectionNode[] = [
          {
            ...base,
            id: 'a',
            number: 1,
            filePath: file('records.docx'),
            selectedText: '2001 项已完成'
          },
          {
            ...base,
            id: 'b',
            number: 2,
            filePath: file('register.xlsx'),
            selectedText: JSON.stringify({ cells: [[{ value: 1, formula: null }]], merges: [] }),
            anchor: {
              kind: 'excel',
              sheetId: 'sheet1',
              sheetName: '巡检明细',
              range: 'C10001',
              startRow: 10000,
              endRow: 10000,
              startColumn: 2,
              endColumn: 2
            }
          },
          {
            ...base,
            id: 'c',
            number: 3,
            filePath: file('brief.pptx'),
            selectedText: '',
            anchor: {
              kind: 'ppt',
              mode: 'element',
              page: 1,
              revision: createHash('sha256').update(bytes).digest('hex'),
              slideId,
              elementId: slideId + '#' + ppt.getShapeId(ppt.getSlideCharts(slide)[0].shape)
            }
          },
          {
            ...base,
            id: 'd',
            number: 4,
            filePath: file('delivery.pdf'),
            selectedText: '8001',
            anchor: { kind: 'pdf', startPage: 1, endPage: 1, start: 3, end: 7 }
          }
        ]
        for (const node of nodes) {
          const resolve = await prepareSelections(node.filePath)
          node.engineRef = resolve(node)
          expect(node.engineRef, node.id).toBeTruthy()
          if (node.id === 'a') expect(() => resolve({ ...node, selectedText: '待复核' })).toThrow()
          if (node.id === 'b') expect(resolve({ ...node, selectedText: '{}' })).toBeUndefined()
        }
        const prompt = renderSelectedReferencesText(buildReferenceScope({ contentNodes: nodes }))
        const refs = [...prompt.matchAll(/^ref=(.+)$/gm)].map((m) => m[1])
        expect(refs).toEqual(nodes.map((n) => n.engineRef))
        await runDocumentScript(
          ctx,
          cwd,
          `import {Workbook} from '@ncurator/excel'
import {Document} from '@ncurator/word'
import {Presentation} from '@ncurator/ppt'
import {PDF} from '@ncurator/pdf'
import assert from 'node:assert/strict'
const [a,b,c,d]=${JSON.stringify(refs)}
const word=await Document.open('records.docx')
assert.equal(word.get(a).text,'2001 项已完成')
word.get(a).replace('修改后的答复')
assert.throws(()=>word.get(a),{code:'STALE_REF'})
const book=await Workbook.open('register.xlsx')
assert.deepEqual(book.get(b).values,[[1]])
assert.throws(()=>book.get(a),{code:'STALE_REF'})
const deck=await Presentation.open('brief.pptx')
assert.equal(deck.get(c).series[0].values[0],2001)
const pdf=await PDF.open('delivery.pdf')
assert.equal(pdf.get(d).text,'8001')
await pdf.close()`
        )
        const changes = await ctx.finalizeRunFileChanges()
        expect(changes.map((c) => c.capability).sort()).toEqual(['docx', 'excel', 'pdf', 'ppt'])
        expect(changes.every((c) => c.status === 'applied' && c.previewPath)).toBe(true)
        for (const change of changes) {
          const reverted = await runtime.aiFileChangeService.revertRecord({
            changeId: change.id
          })
          expect(reverted.success).toBe(true)
        }
        expect((await fs.readFile(file('register.xlsx'))).equals(original)).toBe(true)
        for (const name of ['records.docx', 'brief.pptx', 'delivery.pdf'])
          await expect(fs.access(file(name))).rejects.toMatchObject({ code: 'ENOENT' })
      },
      assert: async () => {}
    })
  }, 120000)
})
