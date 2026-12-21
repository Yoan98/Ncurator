import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
import { createElement } from 'react'
import { Document, Image, Page, renderToBuffer } from '@react-pdf/renderer'
describe('AI pdf SDK', () => {
  it('pdf-image-only-page-contract', async () => {
    await runBackendCase({
      caseId: 'pdf-image-only-page-contract',
      domain: 'ai',
      suite: 'engine',
      groups: ['pdf'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description: '验证扫描页的文字层、图片计数和原生页面渲染。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const ctx = runtime.createAiRunContext()
        const script = (source: string) => runDocumentScript(ctx, cwd, source)
        const imagePath = path.join(runtime.workspaceRoot, 'scan.png')
        const sourcePath = path.join(runtime.workspaceRoot, 'scan.pdf')
        await fs.writeFile(
          imagePath,
          Buffer.from(
            'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
            'base64'
          )
        )
        const document = createElement(
          Document,
          null,
          createElement(Page, { size: [200, 200] }, createElement(Image, { src: imagePath }))
        )
        await fs.writeFile(sourcePath, await renderToBuffer(document))

        const output = await script(`import {PDF} from '@ncurator/pdf'
import assert from 'node:assert/strict'
const doc=await PDF.open('scan.pdf'), page=doc.pages.get(1)
assert.equal(await page.text(),'')
const info=await page.info()
assert.equal(info.textLayer,'empty')
assert.ok(info.imageCount>0)
console.log((await page.render()).path)
await doc.close()`)
        expect((await fs.readFile(output.trim())).subarray(1, 4).toString()).toBe('PNG')
        expect(await ctx.finalizeRunFileChanges()).toEqual([])
      },
      assert: async () => {}
    })
  })
})
