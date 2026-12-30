import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
const PDF_FIXTURE = path.resolve('tests/fixtures/workspace/学习笔记/深度学习.pdf')
describe('AI pdf SDK', () => {
  it('pdf-outline-read-search-contract', async () => {
    await runBackendCase({
      caseId: 'pdf-outline-read-search-contract',
      evaluation: 'EV-AI-ENGINE-004',
      domain: 'ai',
      suite: 'engine',
      groups: ['pdf'],
      harnessMode: 'engine-real',
      fixtures: [PDF_FIXTURE],
      runMode: 'single',
      description: '验证真实 PDF 页数、标题、按页文字搜索、渲染和越界错误。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const ctx = runtime.createAiRunContext()
        const script = (source: string) => runDocumentScript(ctx, cwd, source)
        const src = runtime.getFixtureWorkspacePath(PDF_FIXTURE)
        const original = await fs.readFile(src)
        await fs.copyFile(src, path.join(cwd, 'reference.pdf'))
        const { PDFDocument } = await import('mupdf')
        const encoded = new PDFDocument()
        try {
          const face = encoded.addObject({
            Type: 'Font',
            Subtype: 'Type0',
            BaseFont: 'STSong-Light',
            Encoding: 'UniGB-UTF16-H',
            DescendantFonts: [
              {
                Type: 'Font',
                Subtype: 'CIDFontType0',
                BaseFont: 'STSong-Light',
                FontDescriptor: {
                  Type: 'FontDescriptor',
                  FontName: 'STSong-Light',
                  Flags: 4,
                  FontBBox: [-250, -250, 1200, 1100],
                  Ascent: 880,
                  Descent: -120,
                  CapHeight: 700,
                  ItalicAngle: 0,
                  StemV: 80
                },
                CIDSystemInfo: {
                  Registry: encoded.newString('Adobe'),
                  Ordering: encoded.newString('GB1'),
                  Supplement: 4
                }
              }
            ]
          })
          const page = encoded.addPage(
            [0, 0, 250, 100],
            0,
            { Font: { F: face } },
            'BT /F 18 Tf 20 40 Td <4E2D6587> Tj ET'
          )
          encoded.insertPage(-1, page)
          const bytes = encoded.saveToBuffer()
          try {
            await fs.writeFile(path.join(cwd, 'cmap.pdf'), bytes.asUint8Array())
          } finally {
            bytes.destroy()
          }
        } finally {
          encoded.destroy()
        }
        const output = await script(`import {PDF} from '@ncurator/pdf'
import assert from 'node:assert/strict'
const mapped=await PDF.open('cmap.pdf')
assert.equal((await mapped.pages.get(1).text()).trim(),'中文')
assert.equal((await mapped.pages.get(1).info()).textLayer,'available')
assert.ok((await mapped.pages.get(1).render()).width>0)
await mapped.close()
const doc=await PDF.open('reference.pdf')
assert.equal(doc.pages.length,11)
assert.equal([...doc.pages].length,11)
assert.equal((await doc.metadata()).title,'深度学习')
assert.ok(Array.isArray(await doc.outline()))
const a=await doc.pages.get(1).text()
assert.match(a,/architecture/i)
assert.ok(!a.includes(String.fromCharCode(0)))
assert.ok((await doc.pages.get(8).text()+await doc.pages.get(9).text()).includes('过度拟合'))
assert.throws(()=>doc.pages.get(12),{code:'INVALID_INDEX'})
console.log((await doc.pages.get(9).render()).path)
await doc.close()`)
        expect((await fs.readFile(output.trim())).subarray(1, 4).toString()).toBe('PNG')
        expect((await fs.readFile(src)).equals(original)).toBe(true)
        expect(await ctx.finalizeRunFileChanges()).toEqual([])
      },
      assert: async () => {}
    })
  })
})
