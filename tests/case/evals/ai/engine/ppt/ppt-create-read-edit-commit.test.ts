import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  getSlides,
  getSlideText,
  loadPresentation,
  getSlideTables,
  getTableCell,
  getTableCellText,
  getSlideNotes
} from '@office-kit/pptx'
describe('AI ppt SDK', () => {
  it('ppt-create-read-edit-commit', async () => {
    await runBackendCase({
      caseId: 'ppt-create-read-edit-commit',
      evaluation: 'EV-AI-ENGINE-003',
      domain: 'ai',
      suite: 'engine',
      groups: ['ppt'],
      harnessMode: 'engine-real',
      fixtures: [],
      runMode: 'single',
      description: '验证原生页面、文字和复制独立性，核对拒绝覆盖与脚本错误后的成品。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const ctx = runtime.createAiRunContext()
        const script = (source: string) => runDocumentScript(ctx, cwd, source)
        const output = await script(`import {Presentation} from '@ncurator/ppt'
const deck=Presentation.create(), slide=deck.slides.add()
const title=slide.addTextBox('标题',{x:40,y:50,width:300,height:60})
title.fontSize=24
slide.duplicate().textBoxes[0].text='副本'
slide.addTable([['成本','4,820']],{x:40,y:140,width:300,height:90})
slide.notes='备注'
await deck.saveAs('deck.pptx')
const again=await Presentation.open('deck.pptx')
const last=again.slides.get(2)
last.textBoxes[0].text='第二页'
last.moveTo(1)
again.slides.get(2).find('4,820').one().replace('5,060')
const tmp=again.slides.add()
tmp.addTextBox('要删除的页面',{x:40,y:50,width:300,height:60})
tmp.remove()
await again.save()
try{await deck.save()}catch(e){console.log(e.code)}
try{await deck.saveAs('deck.pptx')}catch(e){console.log(e.state)}`)
        expect(output).toContain('FILE_CHANGED')
        expect(output).toContain('not_written')
        const actual = await loadPresentation(await fs.readFile(path.join(cwd, 'deck.pptx')))
        expect(getSlides(actual).map((slide) => getSlideText(slide).trim())).toEqual([
          '第二页',
          '标题'
        ])
        const edited = getSlides(actual)[1]
        expect(getSlideNotes(edited)?.trim()).toBe('备注')
        expect(getTableCellText(getTableCell(getSlideTables(edited)[0], 0, 1))).toBe('5,060')
        const records = await ctx.finalizeRunFileChanges()
        expect(records).toHaveLength(1)
        expect(records[0].status).toBe('applied')
      },
      assert: async () => {}
    })
  })
})
