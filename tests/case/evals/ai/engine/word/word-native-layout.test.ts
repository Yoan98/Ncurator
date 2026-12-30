import JSZip from 'jszip'
import { WordPackage } from '../../../../../../src/main/services/documentEngines/word/package'
import { change, objects } from '../../../../../../src/main/services/documentEngines/word/attachments'
import fs from 'node:fs/promises'
import path from 'node:path'
import { it, expect } from 'vitest'
import { elements, root } from '../../../../../harness/backend/officeFiles'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
it('word-native-layout', async () => {
  await runBackendCase({
    caseId: 'word-native-layout',
    evaluation: 'EV-AI-ENGINE-001',
    domain: 'ai',
    suite: 'engine',
    groups: ['word'],
    harnessMode: 'engine-real',
    fixtures: [],
    runMode: 'single',
    description: '分页分节、合同表单、嵌入附件和真实分页预览',
    execute: async (runtime) => {
      const ctx = runtime.createAiRunContext()
      await runDocumentScript(
        ctx,
        runtime.workspaceRoot,
        `import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {Document} from '@ncurator/word'
import {Workbook} from '@ncurator/excel'
import {PDF} from '@ncurator/pdf'
const book=Workbook.create()
book.sheets.add('数据').cell('A1').value='总额'
await book.saveAs('scratch.xlsx')
const data=await fs.readFile('scratch.xlsx')
await fs.unlink('scratch.xlsx')
const pdf=PDF.create()
pdf.pages.add({size:'A4'}).drawText('Attachment',{x:36,y:36,fontSize:12})
await pdf.saveAs('scratch.pdf')
const pdfBytes=await fs.readFile('scratch.pdf')
await fs.unlink('scratch.pdf')
const doc=Document.create()
const title=doc.addParagraph('合同')
doc.setParagraphStyle('ContractTitle',{name:'合同标题',layout:{keepNext:true},text:{bold:true,fontSize:18}})
title.styleId='ContractTitle'
title.headingLevel=1
doc.differentOddEvenHeaders=true
title.addNote('footnote','来源说明')
const grid=doc.addTable([['甲','乙'],['丙','丁']])
grid.merge(1,1,2,2)
grid.split(1,1)
grid.insertRow(2,['中','间'])
grid.insertColumn(3,['1','2','3'])
assert.equal(grid.cell(2,3).text,'2')
grid.deleteColumn(3)
grid.deleteRow(2)
const repeat=doc.addParagraph('一月 一月')
assert.equal(doc.replaceAll('一月','十二月'),2)
assert.equal(repeat.text,'十二月 十二月')
const icon=repeat.addImage(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=','base64'),{width:20,height:20})
icon.resize(22,22)
icon.setCrop({left:.05})
icon.setWrap('square',4,2)
title.setLayout({align:'center',afterPt:8,keepNext:true})
title.addBookmark('chapter')
title.find('合同').one().setStyle({highlight:'yellow',strike:true})
const list=doc.createList('decimal')
doc.addParagraph('资料').setList(list)
const table=doc.addTable([['姓名',''],['日期','']])
table.setColumnWidths([60,190])
table.setRowLayout(1,{keepTogether:true,repeatHeader:true})
const cell=table.cell(1,2)
cell.setLayout({borders:{left:false,right:false,top:false,bottom:{widthPt:1}},vertical:'center'})
cell.paragraphs[0].addControl({kind:'text',tag:'name'})
table.cell(2,2).paragraphs[0].addControl({kind:'date',tag:'date',value:'2026-05-12'})
const para=doc.addParagraph('完成')
para.addControl({kind:'checkbox',tag:'done'})
para.addControl({kind:'dropdown',tag:'type',choices:['甲','乙']})
para.addBreak('page')
const second=doc.addSection()
second.setPage({columns:2,columnGapPt:12,pageNumberStart:1,pageNumberFormat:'lowerRoman'})
second.footer.addPageNumber()
const p=doc.addParagraph('附件')
p.addHyperlink('返回','#chapter')
p.addField('REF chapter','合同')
await p.addAttachment('明细.xlsx',data)
await p.addAttachment('memo.txt',Buffer.from('old'))
await p.addAttachment('说明.pdf',pdfBytes)
await p.addAttachment('清单.xlsx',data)
await doc.saveAs('report.docx')
const saved=await Document.open('report.docx')
assert.equal(saved.sectionCount,2)
assert.equal(saved.differentOddEvenHeaders,true)
assert.equal(saved.paragraphStyles.find(s=>s.id==='ContractTitle').name,'合同标题')
assert.equal(saved.paragraphs[0].runs[0].effectiveStyle.bold,true)
assert.equal(saved.section(2).page.columns,2)
assert.equal(saved.controls.length,4)
assert.equal(saved.controls[0].value,'')
assert.equal(saved.images.length,1)
assert.throws(()=>{saved.controls[1].value='2025-02-29'},{code:'INVALID_DATE'})
assert.throws(()=>{saved.controls[3].value='丙'},{code:'INVALID_CONTROL_VALUE'})
assert.deepEqual(Buffer.from(saved.attachments[0].bytes()),data)
saved.controls[0].value='李四'
saved.controls[2].value=true
saved.controls[3].value='乙'
saved.attachments[1].replace(Buffer.from('new'))
await saved.save()
const updated=await Document.open('report.docx')
assert.deepEqual(updated.controls.map(c=>c.value),['李四','2026-05-12',true,'乙'])
assert.equal(Buffer.from(updated.attachments[1].bytes()).toString(),'new')
const preview=await updated.render({page:1})
assert.equal(preview.images.length,1)
assert.ok(preview.pages>=2)
updated.attachments[1].delete()
assert.equal(updated.attachments.length,3)
assert.equal(updated.attachments[1].name,'说明.pdf')
assert.deepEqual(Buffer.from(updated.attachments[1].bytes()),pdfBytes)
assert.equal((await fs.readFile(preview.images[0].path)).subarray(1,4).toString(),'PNG')
`,
        120000
      )
      const records = await ctx.finalizeRunFileChanges()
      expect(records.map((r) => r.fileName)).toEqual(['report.docx'])
      expect(records[0].error).toBeUndefined()
      const zip = await JSZip.loadAsync(
        await fs.readFile(path.join(runtime.workspaceRoot, 'report.docx'))
      )
      const xml = await zip.file('word/document.xml')!.async('text')
      for (const item of [
        'w:type="page"',
        'w:pgNumType',
        'wp:wrapSquare',
        'a:srcRect',
        'w:footnoteReference',
        'lowerRoman',
        'w:sectPr',
        'w14:checked',
        '李四',
        'w:keepNext',
        'w:bookmarkStart',
        'w:numPr',
        'o:OLEObject'
      ])
        expect(xml).toContain(item)
      const form = elements(await root(zip, 'word/document.xml'), 'tbl').find((t) =>
        elements(t, 'tag').some((tag) => tag.getAttribute('w:val') === 'name')
      )!
      expect(elements(form, 'tblLayout')[0].getAttribute('w:type')).toBe('fixed')
      const field = elements(form, 'tc').find((c) =>
        elements(c, 'tag').some((tag) => tag.getAttribute('w:val') === 'name')
      )!
      expect(elements(field, 'tcW')[0].getAttribute('w:w')).toBe('3800')
      expect(elements(field, 'bottom')[0].getAttribute('w:val')).toBe('single')
      expect(elements(field, 'sdtContent')[0].textContent).toBe('李四')
      expect(await zip.file('word/footnotes.xml')!.async('text')).toContain('来源说明')
      const rels = await zip.file('word/_rels/document.xml.rels')!.async('text')
      expect(rels).toContain('/package"')
      expect(rels).toContain('/oleObject"')
      expect(await zip.file('word/embeddings/object1.xlsx')!.async('uint8array')).toBeTruthy()
      const report = path.join(runtime.workspaceRoot, 'report.docx')
      const original = await fs.readFile(report)
      // Equal-length Chinese labels must not collapse to identical missing-glyph boxes.
      const firstIcon = await zip.file('word/media/image2.png')!.async('nodebuffer')
      const lastIcon = await zip.file('word/media/image5.png')!.async('nodebuffer')
      expect(firstIcon.equals(lastIcon)).toBe(false)
      const shared = new WordPackage(new Uint8Array(original))
      shared.link(
        'media/image2.png',
        'http://schemas.openxmlformats.org/officeDocument/2006/relationships/image'
      )
      change(shared, objects(shared)[0])
      expect(shared.has('word/media/image2.png')).toBe(true)
      const edit = runtime.createAiRunContext({ runId: runtime.runId + '-edit' })
      await runDocumentScript(
        edit,
        runtime.workspaceRoot,
        `import {Document} from '@ncurator/word'
 import assert from 'node:assert/strict'
 import fs from 'node:fs/promises'
 const original=await fs.readFile('report.docx')
 const draft=await Document.open('report.docx')
 draft.addParagraph('丢弃的草稿')
 await draft.save()
 await fs.writeFile('report.docx',original)
 await assert.rejects(draft.save(),{code:'FILE_CHANGED',state:'not_written'})
 assert.deepEqual(await fs.readFile('report.docx'),original)
 const doc=await Document.open('report.docx')
 doc.attachments[1].replace(Buffer.from('changed'))
 doc.attachments[0].delete()
 doc.controls[1].value=''
 doc.addParagraph('日期').addControl({kind:'date',tag:'optional',value:''})
 await doc.save()
 const result=await Document.open('report.docx')
 assert.equal(result.controls[1].value,'')
 assert.equal(result.controls.at(-1).value,'')`
      )
      const changes = await edit.finalizeRunFileChanges()
      const cleaned = await JSZip.loadAsync(await fs.readFile(report))
      expect(await cleaned.file('word/document.xml')!.async('text')).not.toContain('丢弃的草稿')
      expect(cleaned.file('word/media/image2.png')).toBeNull()
      expect(await cleaned.file('[Content_Types].xml')!.async('text')).not.toContain(
        '/word/media/image2.png'
      )
      expect(await cleaned.file('word/document.xml')!.async('text')).not.toContain('w:fullDate')
      expect(changes).toHaveLength(1)
      expect(changes[0].error).toBeUndefined()
      expect(changes[0].operation).toBe('updated')
      expect(changes[0].previewPath).toBeTruthy()
      expect(
        (await runtime.aiFileChangeService.revertRecord({ changeId: changes[0].id })).success
      ).toBe(true)
      expect((await fs.readFile(report)).equals(original)).toBe(true)
    },
    assert: async () => {}
  })
}, 180000)
