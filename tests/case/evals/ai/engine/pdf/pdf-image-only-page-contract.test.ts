import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

const SCAN_FIXTURE = path.resolve('tests/fixtures/workspace/合同/scan.pdf')

describe('AI pdf SDK', () => {
  it('pdf-image-only-page-contract', async () => {
    await runBackendCase({
      caseId: 'pdf-image-only-page-contract',
      evaluation: 'EV-AI-ENGINE-004',
      domain: 'ai',
      suite: 'engine',
      groups: ['pdf'],
      harnessMode: 'engine-real',
      fixtures: [SCAN_FIXTURE],
      runMode: 'single',
      description: '验证扫描页的文字层、图片计数和原生页面渲染。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const ctx = runtime.createAiRunContext()
        const script = (source: string) => runDocumentScript(ctx, cwd, source)
        await fs.copyFile(runtime.getFixtureWorkspacePath(SCAN_FIXTURE), path.join(cwd, 'scan.pdf'))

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
