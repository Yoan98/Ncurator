import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

const files = [
  '中小学幼儿园教师培训课程指导标准(数学)',
  '合同审阅',
  '项目方案',
  'docx-visual-kinds',
  '申请公租房“高效办成一件事”操作指引'
].map((n) => 'tests/fixtures/workspace/' + n + '.docx')
const xml = async (zip: JSZip, file = 'word/document.xml') =>
  new DOMParser().parseFromString(await zip.file(file)!.async('text'), 'application/xml')
const elements = (e: Document | Element, name: string) => Array.from(e.getElementsByTagName(name))
const text = (e: Document | Element) =>
  elements(e, 'w:t')
    .map((n) => n.textContent)
    .join('')
describe('Word native editing', () => {
  it('word-long-and-review', async () => {
    await runBackendCase({
      caseId: 'word-long-and-review',
      evaluation: 'EV-AI-ENGINE-001',
      domain: 'ai',
      suite: 'engine',
      groups: ['word'],
      harnessMode: 'engine-real',
      fixtures: files,
      runMode: 'single',
      description: '从真实长文档定位同名内容并移动连续章节，独立核对修订、批注线程和共享页脚。',
      execute: async (runtime) => {
        const ctx = runtime.createAiRunContext(),
          cwd = runtime.workspaceRoot
        const load = async (n: string) =>
          JSZip.loadAsync(await fs.readFile(path.join(cwd, n + '.docx')))
        for (const [i, name] of ['training', 'contract', 'project', 'visual'].entries())
          await fs.copyFile(
            runtime.getFixtureWorkspacePath(files[i]),
            path.join(cwd, name + '.docx')
          )
        const broken = await JSZip.loadAsync(
          await fs.readFile(runtime.getFixtureWorkspacePath(files[4]))
        )
        const rels = 'word/_rels/document.xml.rels'
        const originalLinks = await broken.file(rels)!.async('text')
        const damaged = originalLinks.replace('"media/image1.png"', '"NULL"')
        expect(damaged).not.toBe(originalLinks)
        broken.file(rels, damaged)
        await fs.writeFile(
          path.join(cwd, 'screenshots.docx'),
          await broken.generateAsync({ type: 'nodebuffer' })
        )
        const before = await load('project')
        await runDocumentScript(
          ctx,
          cwd,
          `import {Document} from '@ncurator/word'
import assert from 'node:assert/strict'
const manual=await Document.open('screenshots.docx')
assert.ok(manual.images.some(i=>i.available))
assert.ok(manual.images.some(i=>!i.available))
assert.ok(manual.check().issues.some(i=>i.code==='image-missing'&&i.origin==='existing'))
manual.addTable([['功能','工时'],['登录','2 人日']])
await manual.save()
const training=await Document.open('training.docx')
assert.equal(training.tables.length,99)
assert.equal(training.find('【培训目标】').length,48)
const blocks=training.body.blocks
const topic=blocks.findIndex(b=>b.text.startsWith('例1：“图形的认识与测量”'))
assert.ok(topic>=0)
const target=blocks[topic+1].find('【培训目标】').one()
target.replace('【本节目标】')
target.setStyle({bold:true,color:'#115577'})
assert.equal(target.style.bold,true)
assert.equal(target.effectiveStyle.color,'#115577')
const chapter=training.body.range(blocks[39],blocks[46])
assert.equal(chapter.blocks.filter(b=>b.kind==='Table').length,2)
chapter.moveBefore(blocks[33])
await training.save()
const doc=await Document.open('contract.docx')
assert.equal(doc.comments.length,52)
assert.equal(doc.comments.filter(c=>c.anchor!==null).length,51)
const question=doc.comments.find(c=>c.author==='王老师'&&c.id==='50')
const reply=doc.replyToComment(question.id,'按周五走。','项目办')
assert.equal(doc.comments.find(c=>c.id===reply).parentId,question.id)
doc.find('120').one().replace('180')
for(const revision of doc.revisions){
 if(revision.id==='120')continue
 if(['100','101','103'].includes(revision.id))doc.acceptRevision(revision.id)
 else doc.rejectRevision(revision.id)
}
assert.deepEqual(doc.revisions.map(r=>r.id),['120'])
const visual=await Document.open('visual.docx')
const title=visual.paragraphs.find(p=>p.text.length>=2)
const end=title.text.length
title.range(end-2,end).setStyle({bold:true,fontSize:12})
title.appendText('-B')
await visual.saveAs('suffix.docx')
const savedTitle=(await Document.open('suffix.docx')).paragraphs.find(p=>p.text===title.text)
const suffix=savedTitle.range(end,end+2)
assert.equal(suffix.style.bold,true)
assert.equal(suffix.style.fontSize,12)
suffix.setStyle({bold:false})
assert.equal(savedTitle.range(end-2,end).style.bold,true)
const logo=visual.images.find(i=>i.name==='word/media/image.png')
assert.ok(logo?.available)
const preview=await logo.render()
assert.equal(preview.width,640)
assert.equal(preview.height,280)
const attached=doc.addParagraph('附图').addImage(logo.bytes(),{width:320,height:140,alt:'示意图'})
assert.equal(attached.alt,'示意图')
attached.replace(logo.bytes())
await doc.saveAs('accepted.docx')
const reopened=await Document.open('accepted.docx')
assert.deepEqual(reopened.images.find(i=>i.alt==='示意图').bytes(),logo.bytes())
const other=await Document.open('contract.docx')
other.find('120').one().replace('180')
for(const id of ['100','101'])other.rejectRevision(id)
await other.saveAs('rejected.docx')
const project=await Document.open('project.docx')
const middle=project.section(2)
const original=middle.footer.text
middle.setPage({width:841.9,height:595.3,left:'2cm',right:'20mm',differentFirstPage:true,pageNumberStart:1})
middle.header.setTable([['星桥交付项目','内部评审']])
middle.getHeader('first').text='评审稿'
middle.footer.addPageNumber()
middle.getFooter('first').copyFrom(middle.footer)
assert.ok(middle.getFooter('first').fields.includes('PAGE'))
assert.equal(middle.getFooter('first').imageCount,middle.footer.imageCount)
assert.equal(middle.getFooter('first').text,middle.footer.text)
assert.equal(project.section(3).footer.text,original)
await project.save()
`
        )
        const training = await xml(await load('training'))
        expect(elements(training, 'w:tbl')).toHaveLength(99)
        expect(text(training).split('【培训目标】')).toHaveLength(48)
        expect(text(training).split('【本节目标】')).toHaveLength(2)
        const original = await xml(
          await JSZip.loadAsync(await fs.readFile(runtime.getFixtureWorkspacePath(files[0])))
        )
        const body = (doc: Document) =>
          Array.from(elements(doc, 'w:body')[0].childNodes).filter(
            (e): e is Element => e.nodeType === 1
          )
        expect(body(training).slice(33, 41).map(text)).toEqual(
          body(original).slice(39, 47).map(text)
        )
        const accepted = await load('accepted')
        const a = await xml(accepted)
        expect(text(a)).toContain('合同总额为人民币180万元')
        expect(text(a)).toContain('风险提示：接口联调通过不等于业务验收通过。')
        expect(text(a).indexOf('付款说明')).toBeLessThan(text(a).indexOf('验收说明'))
        expect(elements(a, 'w:commentRangeStart')).toHaveLength(51)
        expect(text(await xml(await load('rejected')))).toContain('合同总额为人民币100万元')
        const comments = elements(await xml(accepted, 'word/comments.xml'), 'w:comment')
        expect(comments).toHaveLength(53)
        const pid = (c: Element) => elements(c, 'w:p').at(-1)!.getAttribute('w14:paraId')
        const parent = pid(comments.find((c) => c.getAttribute('w:id') === '50')!)
        const replyId = pid(comments.find((c) => text(c) === '按周五走。')!)
        const threads = elements(await xml(accepted, 'word/commentsExtended.xml'), 'w15:commentEx')
        expect(
          threads
            .find((t) => t.getAttribute('w15:paraId') === replyId)
            ?.getAttribute('w15:paraIdParent')
        ).toBe(parent)
        const project = await load('project')
        const section = elements(await xml(project), 'w:sectPr')
        expect(section).toHaveLength(3)
        const ids = section.map((s) => elements(s, 'w:footerReference')[0].getAttribute('r:id'))
        expect(ids[0]).toBe(ids[2])
        expect(ids[1]).not.toBe(ids[0])
        for (const f of ['word/footer1.xml', 'word/_rels/footer1.xml.rels'])
          expect(await project.file(f)!.async('text')).toBe(await before.file(f)!.async('text'))
        expect(await project.file('word/_rels/footer2.xml.rels')!.async('text')).toContain(
          'https://example.org/project'
        )
        expect(await project.file('word/footer2.xml')!.async('text')).toContain(' PAGE ')
        const updated = await load('screenshots')
        expect(await updated.file(rels)!.async('text')).toBe(damaged)
        expect(text(await xml(updated))).toContain('登录2 人日')
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(6)
        expect(records.map((record) => record.fileName).sort()).toEqual([
          'accepted.docx',
          'project.docx',
          'rejected.docx',
          'screenshots.docx',
          'suffix.docx',
          'training.docx'
        ])
        for (const record of records) {
          expect(record.error, record.fileName).toBeUndefined()
          expect(record.previewPath, record.fileName).toBeTruthy()
          const review = await JSZip.loadAsync(await fs.readFile(record.previewPath!))
          expect(text(await xml(review)).length, record.fileName).toBeGreaterThan(0)
        }
      },
      assert: async () => {}
    })
  }, 120000)
})
