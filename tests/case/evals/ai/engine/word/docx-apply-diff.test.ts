import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import { Document, Paragraph, TextRun, Packer } from 'docx'
describe('AI word SDK', () => {
  it('docx-apply-diff', async () => {
    await runBackendCase({
      caseId: 'docx-apply-diff',
      evaluation: 'EV-AI-ENGINE-001',
      domain: 'ai',
      suite: 'engine',
      groups: ['word'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description: '验证跨文字片段替换、表格、两次写入净差异和原始字节回退。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const ctx = runtime.createAiRunContext()
        const script = (source: string) => runDocumentScript(ctx, cwd, source)
        const file = path.join(cwd, 'template.docx')
        const doc = new Document({
          sections: [
            {
              children: [
                new Paragraph({
                  children: [
                    new TextRun({ text: '款项 10', bold: true }),
                    new TextRun({ text: '0 元', color: '224488' })
                  ]
                })
              ]
            }
          ]
        })
        const original = await Packer.toBuffer(doc)
        await fs.writeFile(file, original)
        await script(`import {Document} from '@ncurator/word'
const doc=await Document.open('template.docx')
doc.find('100').one().replace('120')
await doc.save()
doc.find('120').one().replace('180')
doc.addTable([['阶段','预计'],['验收','月底']])
doc.find('月底').one().replace('周五')
await doc.save()`)
        const zip = await JSZip.loadAsync(await fs.readFile(file))
        const xml = await zip.file('word/document.xml')!.async('text')
        const body = new DOMParser().parseFromString(xml, 'application/xml')
        const runs = Array.from(body.getElementsByTagName('w:p')[0].getElementsByTagName('w:r'))
        expect(runs.map((run) => run.textContent).join('')).toBe('款项 180 元')
        // The last zero keeps its original colour across both amount changes.
        expect(runs.map((run) => run.textContent)).toEqual(['款项 18', '0 元'])
        expect(runs[0].getElementsByTagName('w:b')).toHaveLength(1)
        expect(runs[1].getElementsByTagName('w:color')[0].getAttribute('w:val')).toBe('224488')
        expect(body.getElementsByTagName('w:tbl')[0].textContent).toContain('周五')
        expect(body.documentElement!.textContent).not.toContain('120 元')
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(1)
        expect(records[0].status).toBe('applied')
        const review = await JSZip.loadAsync(await fs.readFile(records[0].previewPath!))
        expect(await review.file('word/document.xml')!.async('text')).toContain('ncr:region')
        expect(
          (await runtime.aiFileChangeService.revertRecord({ changeId: records[0].id }))
            .success
        ).toBe(true)
        expect((await fs.readFile(file)).equals(original)).toBe(true)
      },
      assert: async () => {}
    })
  })
})
