import fs from 'node:fs/promises'
import path from 'node:path'
import { openPdfReader } from '../../../../../../src/main/services/documentEngines/pdf/reader'
import { it, expect } from 'vitest'
import { checkChineseFields } from '../../../../../harness/backend/officePdf'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
it('pdf-forms-and-markup', async () => {
  await runBackendCase({
    caseId: 'pdf-forms-and-markup',
    evaluation: 'EV-AI-ENGINE-004',
    domain: 'ai',
    suite: 'engine',
    groups: ['pdf'],
    harnessMode: 'engine-real',
    fixtures: [],
    runMode: 'single',
    description: '表单字段、批注与附件的保存续改',
    execute: async (runtime) => {
      const ctx = runtime.createAiRunContext()
      await runDocumentScript(
        ctx,
        runtime.workspaceRoot,
        `import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {PDF} from '@ncurator/pdf'
const pdf=PDF.create(),p=pdf.pages.add({size:'A4'})
const area={x:70,y:80,width:140,height:25}
p.addField('name','text',area)
p.addField('agree','checkbox',{...area,y:120,width:25})
p.addField('team','dropdown',{...area,y:170},['A','B','邮寄','自取'])
p.addRadioGroup('region',[{value:'East',bounds:{...area,y:300,width:25}},{value:'West',bounds:{...area,y:340,width:25}}])
p.drawText('remove-me',{x:40,y:420,fontSize:12})
p.drawText('retain-me',{x:40,y:470,fontSize:12})
p.addMarkup('Highlight',{...area,y:250},'review')
pdf.addAttachment('notes.txt',Buffer.from('content'))
await pdf.saveAs('report.pdf')
const saved=await PDF.open('report.pdf')
assert.equal(saved.pages.get(1).annotations[0].text,'review')
saved.setField('name','Alice')
saved.setField('agree',true)
saved.setField('team','B')
saved.setField('region','West')
saved.pages.get(1).deleteAnnotation(1)
const pg=saved.pages.get(1)
assert.equal(pg.search('remove-me').length,1)
pg.redact({x:30,y:410,width:160,height:40})
await saved.save()
const result=await PDF.open('report.pdf')
assert.equal(result.fields.find(f=>f.name==='name').value,'Alice')
assert.equal(result.fields.find(f=>f.name==='team').value,'B')
assert.notEqual(result.fields.find(f=>f.name==='agree').value,'Off')
assert.equal(result.pages.get(1).annotations.length,0)
assert.equal(result.pages.get(1).search('remove-me').length,0)
assert.equal(result.pages.get(1).search('retain-me').length,1)
assert.equal(result.fields.find(f=>f.name==='region').value,'West')
assert.equal(Buffer.from(result.attachmentBytes('notes.txt')).toString(),'content')
assert.ok((await fs.stat((await result.pages.get(1).render()).path)).size>500)
result.setField('name','上海A-1(ABC)北京')
result.setField('team','自取')
await result.save()
const edited=await PDF.open('report.pdf')
assert.equal(edited.fields.find(f=>f.name==='name').value,'上海A-1(ABC)北京')
assert.equal(edited.fields.find(f=>f.name==='team').value,'自取')
edited.setField('name','陈琳')
edited.setField('team','邮寄')
await edited.save()
`,
        120000
      )
      const records = await ctx.finalizeRunFileChanges()
      expect(records.map((r) => r.fileName)).toEqual(['report.pdf'])
      expect(records[0].error).toBeUndefined()
      const bytes = await fs.readFile(path.join(runtime.workspaceRoot, 'report.pdf'))
      await checkChineseFields(bytes, ['name', 'team'])
      const pdf = await openPdfReader(new Uint8Array(bytes)).promise
      try {
        const annotations = await (await pdf.getPage(1)).getAnnotations()
        expect(annotations).toHaveLength(5)
        expect(annotations.every((a) => a.hasAppearance)).toBe(true)
        expect(annotations.find((a) => a.fieldName === 'name')?.fieldValue).toBe('陈琳')
        expect(annotations.find((a) => a.fieldName === 'team')?.fieldValue).toEqual(['邮寄'])
        const attachments = await pdf.getAttachments()
        expect(Buffer.from(attachments!['notes.txt'].content).toString()).toBe('content')
      } finally {
        await pdf.destroy()
      }
    },
    assert: async () => {}
  })
}, 180000)
