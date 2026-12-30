import { pdfReviewSchema } from '../../../../../../src/shared/pdfReview'
import { alignPages } from '../../../../../../src/main/services/ai/fileChanges/pdf/matching'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

const fixture = path.resolve('tests/fixtures/workspace/合同/星河项目服务合同.pdf')
describe('PDF native editing', () => {
  it('pdf-native-edit', async () => {
    await runBackendCase({
      caseId: 'pdf-native-edit',
      evaluation: 'EV-AI-ENGINE-004',
      domain: 'ai',
      suite: 'engine',
      groups: ['pdf'],
      harnessMode: 'engine-real',
      fixtures: [fixture],
      runMode: 'single',
      description: '在合同副本原位改字，独立回读、检查未改区域、扫描页、混排、审核和回退。',
      execute: async (runtime) => {
        const ctx = runtime.createAiRunContext(),
          cwd = runtime.workspaceRoot
        const file = path.join(cwd, 'contract.pdf')
        await fs.copyFile(runtime.getFixtureWorkspacePath(fixture), file)
        const before = await fs.readFile(file)
        const { PDFDocument, Matrix, ColorSpace } = await import('mupdf')
        const split = async (name: string, width: number, space: string) => {
          const source = new PDFDocument(before)
          const stream = source.findPage(0).get('Contents')
          const data = stream.readStream()
          const parts = data.asString().replace(/<([a-f0-9]+)>/giu, (_, hex: string) => {
            const runs: string[] = []
            for (let i = 0; i < hex.length; i += width)
              runs.push('<' + hex.slice(i, i + width) + '>')
            return runs.join(space)
          })
          data.destroy()
          stream.writeStream(parts)
          const fileBytes = source.saveToBuffer('compress')
          const bytes = Buffer.from(fileBytes.asUint8Array())
          fileBytes.destroy()
          source.destroy()
          await fs.writeFile(path.join(cwd, name), bytes)
          return bytes
        }
        await split('split.pdf', 4, ' +0.00 ')
        const spaced = await split('spaced.pdf', 4, ' -8 ')
        const incomplete = await split('incomplete.pdf', 2, ' 0 ')
        await runDocumentScript(
          ctx,
          cwd,
          `import {PDF} from '@ncurator/pdf'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
const doc=await PDF.open('contract.pdf')
assert.ok(doc.editable)
const p=doc.pages.get(1)
const before=await p.text()
const untouched={x:0,y:220,width:590,height:590}
const originalBottom=readFileSync((await p.render(untouched)).path)
const original=readFileSync((await doc.pages.get(2).render()).path)
assert.throws(()=>p.find('武汉').one(),{code:'AMBIGUOUS_MATCH'})
const hit=p.find('签订地：武汉').one()
assert.ok(hit.replace('签订地：杭州').fontChanged)
assert.throws(()=>hit.replace('x'),{code:'STALE_RANGE'})
p.find('88 号').one().replace('66 号')
await doc.save()
await doc.close()
const updated=await PDF.open('contract.pdf')
const clean=s=>s.normalize('NFKC').replace(/\\s/g,'')
assert.equal(clean(await updated.pages.get(1).text()),clean(before).replace('签订地:武汉','签订地:杭州').replace('88号','66号'))
assert.ok(originalBottom.equals(readFileSync((await updated.pages.get(1).render(untouched)).path)))
assert.ok(original.equals(readFileSync((await updated.pages.get(2).render()).path)))
await updated.close()
const split=await PDF.open('split.pdf')
const page=split.pages.get(1)
assert.equal(clean(await page.text()),clean(before))
page.find('签订地：武汉').one().replace('签订地：杭州')
page.find('88 号').one().replace('66 号')
await split.save()
await split.close()
for(const name of ['spaced.pdf','incomplete.pdf']){
  const test=await PDF.open(name)
  assert.throws(()=>test.pages.get(1).find('签订地：武汉').one(),{code:'TEXT_NOT_REPLACEABLE'})
  await test.close()
}
const pdf=PDF.create()
const a=pdf.pages.add({size:'A4'})
a.drawText('项目进展',{x:36,y:36,fontSize:18})
a.drawPath([['move',36,60],['line',180,60]],{stroke:'#457687'})
a.addLink({x:36,y:36,width:85,height:20},'https://example.org/')
a.addNote({x:195,y:36,width:20,height:20},'记录')
const img=readFileSync((await a.render({x:0,y:0,width:240,height:90})).path)
const b=pdf.pages.add({size:'Letter'})
b.addImage(img,{x:20,y:20,width:240,height:90})
assert.equal((await b.info()).textLayer,'empty')
assert.throws(()=>b.find('项目').one(),{code:'TEXT_NOT_REPLACEABLE'})
assert.equal(b.images.length,1)
assert.ok(b.extractImage(b.images[0].name).length)
b.replaceImage(b.images[0].name,img)
a.addImage(img,{x:36,y:100,width:240,height:90})
pdf.setMetadata({title:'交付记录'})
pdf.pages.reorder([2,1])
assert.equal(a.index,2)
await pdf.saveAs('mixed.pdf')
await pdf.close()
const check=await PDF.open('mixed.pdf')
assert.equal((await check.metadata()).title,'交付记录')
assert.equal(check.pages.get(2).links[0].uri,'https://example.org/')
assert.equal(check.pages.get(2).images.length,1)
assert.ok(clean(await check.pages.get(2).text()).includes('项目进展'))
assert.equal((await check.pages.get(1).info()).textLayer,'empty')
const joined=PDF.create()
const first=joined.pages.copy(check.pages.get(1))
const cloned=joined.pages.copy(check.pages.get(2),{at:1})
assert.equal(first.index,2)
assert.equal(cloned.links[0].uri,'https://example.org/')
assert.equal(cloned.images.length,1)
const source=check.pages.get(1)
await check.close()
assert.throws(()=>joined.pages.copy(source),{code:'CLOSED'})
assert.equal(joined.pages.length,2)
assert.ok(clean(await cloned.text()).includes('项目进展'))
assert.ok(first.extractImage(first.images[0].name).length)
await joined.saveAs('joined.pdf')
const same=joined.pages.add({size:'A4'})
same.drawText('归档批次：TRAIN-06',{x:36,y:36,fontSize:16})
same.drawText('补充  归档批次：TRAIN-06',{x:36,y:96,fontSize:16})
const savedHit=same.find('TRAIN-06').all()[1]
const batch=same.find('TRAIN-06').all()
assert.equal(batch.length,2)
for (const m of batch) m.replace('TRAIN-07')
assert.throws(()=>savedHit.replace('x'),{code:'STALE_RANGE'})
assert.throws(()=>batch[0].replace('x'),{code:'STALE_RANGE'})
await joined.save()
await joined.close()
const saved=await PDF.open('joined.pdf')
assert.equal(saved.pages.get(1).links[0].uri,'https://example.org/')
assert.equal(saved.pages.get(1).images.length,1)
assert.equal(saved.pages.get(3).search('TRAIN-07').length,2)
assert.equal(saved.pages.get(3).search('TRAIN-06').length,0)
await saved.close()`
        )
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(4)
        const change = records.find((r) => r.path === file)!
        expect(change.capability).toBe('pdf')
        expect(await runtime.aiFileChangeService.reviewVersion(change.id)).toBe('same')
        expect(change.changeCount).toBeGreaterThanOrEqual(2)
        const readPage = async (name: string) => {
          const pdf = new PDFDocument(await fs.readFile(path.join(cwd, name)))
          const page = pdf.loadPage(0)
          const view = page.toPixmap(Matrix.identity, ColorSpace.DeviceRGB)
          const content = page.toStructuredText('')
          const result = { text: content.asText(), pixels: Buffer.from(view.getPixels()) }
          view.destroy()
          content.destroy()
          page.destroy()
          pdf.destroy()
          return result
        }
        const single = await readPage('contract.pdf')
        const multiple = await readPage('split.pdf')
        expect(multiple.text).toBe(single.text)
        expect(multiple.pixels.equals(single.pixels)).toBe(true)
        expect((await fs.readFile(path.join(cwd, 'spaced.pdf'))).equals(spaced)).toBe(true)
        expect((await fs.readFile(path.join(cwd, 'incomplete.pdf'))).equals(incomplete)).toBe(true)
        // A text extractor can report a missing glyph through ToUnicode.
        // Confirm there is visible ink inside both replacement digits.
        const joinedPath = path.join(cwd, 'joined.pdf')
        const created = records.filter((record) => record.path === joinedPath)
        expect(created).toHaveLength(1)
        const [delivery] = created
        expect(delivery).toMatchObject({ capability: 'pdf', operation: 'created', status: 'applied' })
        const createdReview = pdfReviewSchema.parse(
          JSON.parse(await fs.readFile(delivery.previewPath!, 'utf8'))
        )
        expect(createdReview.created).toBe(true)
        expect(createdReview.afterChecksum).toBe(delivery.afterChecksum)
        expect(createdReview.pages.map((page) => page.after?.page)).toEqual([1, 2, 3])
        expect(createdReview.pages.every((page) => !page.before)).toBe(true)
        const joined = new PDFDocument(await fs.readFile(joinedPath))
        const batch = joined.loadPage(2)
        const digits = batch.search('7', {})
        expect(digits).toHaveLength(2)
        const image = batch.toPixmap(Matrix.scale(2, 2), ColorSpace.DeviceGray)
        const pixels = image.getPixels()
        for (const [q] of digits) {
          let ink = 0
          for (let y = Math.ceil(q[1] * 2); y < Math.floor(q[5] * 2); y++)
            for (let x = Math.ceil(q[0] * 2) + 1; x < Math.floor(q[2] * 2) - 1; x++)
              if (pixels[y * image.getStride() + x] < 200) ink++
          expect(ink).toBeGreaterThan(8)
        }
        image.destroy()
        batch.destroy()
        joined.destroy()
        const review = pdfReviewSchema.parse(
          JSON.parse(await fs.readFile(change.previewPath!, 'utf8'))
        )
        const [edited, untouched] = review.pages
        expect(edited.regions.length).toBeGreaterThanOrEqual(2)
        expect(edited.regions.some((d) => d.kind === 'text' && d.to?.includes('杭州'))).toBe(true)
        expect(untouched.regions).toEqual([])
        expect(untouched.moved).toBe(false)
        expect(untouched.before!.image).toBe(untouched.after!.image)
        for (const side of [edited.before!, edited.after!]) {
          const img = await fs.readFile(path.join(path.dirname(change.previewPath!), side.image))
          expect(img.subarray(1, 4).toString()).toBe('PNG')
        }
        const ids = (keys: string) =>
          [...keys].map((key, i) => ({ key, text: key, page: i + 1, object: i + 5 }))
        const inserted = alignPages(ids('ABC'), ids('XABC'))
        expect(inserted.map((p) => p.before?.key)).toEqual([undefined, 'A', 'B', 'C'])
        expect(inserted.some((p) => p.moved)).toBe(false)
        const shifted = alignPages(ids('ABCD'), ids('CAB'))
        expect(shifted.filter((p) => p.moved).map((p) => p.after?.key)).toEqual(['C'])
        expect(shifted.find((p) => !p.after)?.before?.key).toBe('D')
        const rebuilt = (keys: string, amount: number) =>
          ids(keys).map((page) => ({
            ...page,
            key: page.key + amount,
            text: '章节编号 000' + page.key + '\n金额 ' + amount
          }))
        const reorder = alignPages(rebuilt('ABC', 10), rebuilt('CAB', 20))
        expect(reorder.map((pair) => pair.before?.page)).toEqual([3, 1, 2])
        expect(reorder.filter((pair) => pair.moved)).toHaveLength(1)
        const source = path.join(cwd, 'mixed.pdf')
        const sourceBytes = await fs.readFile(source)
        const removed = await runtime.aiFileChangeService.revertRecord({ changeId: delivery.id })
        expect(removed.success).toBe(true)
        await expect(fs.stat(joinedPath)).rejects.toMatchObject({ code: 'ENOENT' })
        expect(await fs.readFile(source)).toEqual(sourceBytes)
        const reverted = await runtime.aiFileChangeService.revertRecord({
          changeId: change.id
        })
        expect(reverted.success).toBe(true)
        expect((await fs.readFile(file)).equals(before)).toBe(true)
      },
      assert: async () => {}
    })
  }, 90000)
})
