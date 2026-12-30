import { pdfReviewSchema } from '../../../../../../src/shared/pdfReview'
import { describe, it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

async function fixture(signed = false) {
  const { PDFDocument, Font } = await import('mupdf')
  const doc = new PDFDocument()
  for (let i = 0; i < 2; i++) doc.insertPage(-1, doc.addPage([0, 0, 300, 370], 0, {}, ''))
  const page = doc.findPage(0)
  const field = doc.addObject({
    FT: 'Tx',
    Type: 'Annot',
    Subtype: 'Widget',
    P: page,
    Rect: [10, 270, 200, 308],
    T: doc.newString('approval'),
    V: doc.newString('Draft'),
    DA: doc.newString('/Helv 12 Tf 0 g'),
    F: 4
  })
  page.put('Annots', [field])
  const font = doc.addSimpleFont(new Font('Helvetica'))
  const root = doc.getTrailer().get('Root')
  root.put('AcroForm', {
    Fields: [field],
    DR: { Font: { Helv: font } },
    DA: doc.newString('/Helv 12 Tf 0 g')
  })
  if (signed)
    root.put('Perms', { DocMDP: doc.addObject({ Type: 'Sig', ByteRange: [0, 20, 50, 90] }) })
  doc.loadPage(0).createLink([15, 220, 50, 245], '#page=2')
  const bytes = Buffer.from(doc.saveToBuffer().asUint8Array())
  doc.destroy()
  return bytes
}

describe('PDF native pages and forms', () => {
  it('pdf-forms-and-destinations', async () => {
    await runBackendCase({
      caseId: 'pdf-forms-and-destinations',
      evaluation: 'EV-AI-ENGINE-004',
      domain: 'ai',
      suite: 'engine',
      groups: ['pdf'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description: '核对页面重组前后的表单登记、外观、书签、裁剪、旋转、内部链接和签名文件保护。',
      execute: async (runtime) => {
        const ctx = runtime.createAiRunContext(),
          cwd = runtime.workspaceRoot
        const file = (p: string) => path.join(cwd, p)
        const original = await fixture(),
          signed = await fixture(true)
        await fs.writeFile(file('fields.pdf'), original)
        await fs.writeFile(file('signed.pdf'), signed)
        await runDocumentScript(
          ctx,
          cwd,
          `import {PDF} from '@ncurator/pdf'
import assert from 'node:assert/strict'
const protectedDoc=await PDF.open('signed.pdf')
assert.ok(!protectedDoc.editable)
const target=PDF.create()
assert.throws(()=>target.pages.copy(protectedDoc.pages.get(1)),{code:'UNSUPPORTED_WRITE'})
assert.throws(()=>protectedDoc.setField('approval','Friday'),{code:'UNSUPPORTED_WRITE'})
await assert.rejects(protectedDoc.save(),{code:'UNSUPPORTED_WRITE'})
await protectedDoc.close()
const doc=await PDF.open('fields.pdf')
doc.setField('approval','Friday')
doc.addBookmark('Review',2)
const held=doc.pages.get(1)
const rotated=doc.pages.get(2)
assert.throws(()=>target.pages.copy(held),e=>['UNSUPPORTED_FORM_COPY','UNSUPPORTED_ANNOTATION_COPY'].includes(e.code))
assert.equal(target.pages.length,0)
target.pages.add({size:'A4'})
await assert.rejects(target.saveAs('signed.pdf'),{code:'UNSUPPORTED_WRITE'})
await target.close()
rotated.setCrop({x:10,y:20,width:270,height:300})
rotated.setRotation(90)
rotated.drawText('Position',{x:24,y:28,fontSize:14,color:'222222'})
doc.pages.reorder([2,1])
assert.equal(held.index,2)
assert.equal(held.links[0].uri,'#page=1')
assert.equal(doc.fields[0].value,'Friday')
assert.deepEqual(held.fields,doc.fields)
assert.equal(held.fields[0].page,2)
assert.deepEqual(rotated.fields,[])
await doc.save()
const only=doc.extractPages([2])
assert.equal(only.fields[0].value,'Friday')
assert.equal(only.pages.get(1).links.length,0)
await only.saveAs('only.pdf')
await only.close()
assert.throws(()=>doc.pages.copy(2),{code:'UNSUPPORTED_FORM_COPY'})
const copy=doc.pages.copy(2,{fieldNamePrefix:'extra_'})
assert.equal(copy.index,3)
doc.setField('extra_approval','Monday')
const spare=doc.pages.copy(1)
doc.pages.remove(spare.index)
assert.throws(()=>spare.index,{code:'STALE_REF'})
await doc.saveAs('duplicate.pdf')
await doc.close()
const saved=await PDF.open('duplicate.pdf')
const position=saved.pages.get(1).search('Position')[0][0]
assert.ok(Math.abs(position.x-24)<1&&Math.abs(position.y-28)<6,JSON.stringify(position))
assert.equal(saved.pages.get(2).links[0].uri,'#page=1')
assert.equal(saved.pages.get(3).links[0].uri,'#page=1')
assert.equal((await saved.outline())[0].pageNumber,1)
await saved.close()`
        )
        const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs')
        const { PDFDocument } = await import('mupdf')
        for (const [filename, n] of [
          ['fields.pdf', 1],
          ['only.pdf', 1],
          ['duplicate.pdf', 2]
        ] as const) {
          const bytes = await fs.readFile(file(filename))
          const pdf = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise
          const fields = await pdf.getFieldObjects()
          expect(Object.keys(fields ?? {})).toHaveLength(n)
          expect(fields?.approval[0].value).toBe('Friday')
          if (n === 2) expect(fields?.extra_approval[0].value).toBe('Monday')
          const physical = new PDFDocument(bytes)
          const widgets = physical.getTrailer().get('Root', 'AcroForm', 'Fields')
          expect(widgets.length).toBe(n)
          for (let i = 0; i < n; i++) expect(widgets.get(i, 'AP', 'N').isStream()).toBe(true)
          if (filename !== 'only.pdf') {
            const first = await pdf.getPage(1)
            expect(first.rotate).toBe(90)
            expect(first.getViewport({ scale: 1 }).width).toBeCloseTo(300)
            expect((await pdf.getOutline())[0].title).toBe('Review')
          }
          physical.destroy()
          await pdf.destroy()
        }
        const changes = await ctx.finalizeRunFileChanges()
        expect(changes).toHaveLength(3)
        expect((await fs.readFile(file('signed.pdf'))).equals(signed)).toBe(true)
        const main = changes.find((c) => c.fileName === 'fields.pdf')!
        expect(main.changeCount).toBeGreaterThanOrEqual(2)
        const history = await fs.readFile(main.previewPath!)
        const review = pdfReviewSchema.parse(JSON.parse(history.toString()))
        expect(review.pages.flatMap((p) => p.regions)).toContainEqual(
          expect.objectContaining({ kind: 'field', from: 'Draft', to: 'Friday' })
        )
        expect(review.properties.find((p) => p.kind === 'bookmark')?.to).toContain('Review')
        const result = await runtime.aiFileChangeService.revertRecord({
          changeId: main.id
        })
        expect(result.success).toBe(true)
        expect((await fs.readFile(file('fields.pdf'))).equals(original)).toBe(true)
        expect((await fs.readFile(main.previewPath!)).equals(history)).toBe(true)
      },
      assert: async () => {}
    })
  }, 90000)
})
