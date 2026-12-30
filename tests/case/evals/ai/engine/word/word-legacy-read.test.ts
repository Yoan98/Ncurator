import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
const legacy =
  'tests/fixtures/workspace/长江干线（江苏段）大型船舶通航安全风险分级管控办法（初稿）.doc'
describe('AI word SDK', () => {
  it('word-legacy-read', async () => {
    await runBackendCase({
      caseId: 'word-legacy-read',
      evaluation: 'EV-AI-ENGINE-001',
      domain: 'ai',
      suite: 'engine',
      groups: ['word'],
      harnessMode: 'engine-real',
      fixtures: [legacy],
      runMode: 'single',
      description: '从真实旧版 Word 读取段落，核对写入保护。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const ctx = runtime.createAiRunContext()
        const script = (source: string) => runDocumentScript(ctx, cwd, source)
        const source = runtime.getFixtureWorkspacePath(legacy)
        const target = path.join(cwd, 'legacy.doc')
        await fs.copyFile(source, target)
        const output = await script(`import {Document} from '@ncurator/word'
const doc=await Document.open('legacy.doc')
console.log(doc.readOnly,doc.find('长江干线').length)
try{doc.find('长江干线').all()[0].replace('edit')}catch(e){console.log(e.code)}
try{await doc.saveAs('unexpected.docx')}catch(e){console.log(e.code)}`)
        expect(output).toMatch(/true [1-9]/)
        expect(output.match(/UNSUPPORTED_WRITE/g)).toHaveLength(2)
        expect((await fs.readFile(source)).equals(await fs.readFile(target))).toBe(true)
        await expect(fs.access(path.join(cwd, 'unexpected.docx'))).rejects.toThrow()
        expect(await ctx.finalizeRunFileChanges()).toEqual([])
      },
      assert: async () => {}
    })
  })
})
