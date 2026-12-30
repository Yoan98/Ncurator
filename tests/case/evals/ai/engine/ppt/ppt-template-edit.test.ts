import JSZip from 'jszip'
import fs from 'node:fs/promises'
import path from 'node:path'
import { it, expect } from 'vitest'
import { elements, root } from '../../../../../harness/backend/officeFiles'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
it('ppt-template-edit', async () => {
  await runBackendCase({
    caseId: 'ppt-template-edit',
    evaluation: 'EV-AI-ENGINE-003',
    domain: 'ai',
    suite: 'engine',
    groups: ['ppt'],
    harnessMode: 'engine-real',
    fixtures: [],
    runMode: 'single',
    description: '演示文稿跨文件复用、表格与版式续改',
    execute: async (runtime) => {
      const ctx = runtime.createAiRunContext()
      await runDocumentScript(
        ctx,
        runtime.workspaceRoot,
        `import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import {Presentation} from '@ncurator/ppt'
const template=Presentation.create(),slide=template.slides.add()
const box=slide.addTextBox('一月', {x:40,y:30,width:240,height:60})
box.hyperlink='https://example.org/'
box.setBullet({kind:'bullet',level:0})
box.setParagraphSpacing(1,{beforePt:4,linePt:22})
const banner=slide.addShape({preset:'rect',x:390,y:26,width:110,height:45})
banner.setGradient(['#225588','#557799'])
banner.setShadow({color:'#121212',blurPt:4,offsetPt:3,angle:45})
const table=slide.addTable([['季度',''],['一月','8']],{x:35,y:120,width:340,height:120})
table.merge(1,1,1,2)
table.cell(2,2).setBorders({bottom:{color:'#123456',width:2}})
slide.notes='保留备注'
const doc=Presentation.create()
doc.slides.copy(slide)
await doc.saveAs('report.pptx')
const saved=await Presentation.open('report.pptx')
const page=saved.slides.get(1)
assert.equal(page.notes,'保留备注')
assert.equal(page.textBoxes[0].hyperlink,'https://example.org/')
const grid=page.tables[0]
const overlay=page.addShape({preset:'rect',x:35,y:250,width:340,height:36,fill:'#EEEEEE'})
const overlaps=async()=> (await saved.check()).issues.filter(e=>e.code==='POSSIBLE_OVERLAP' && e.id===grid.id && e.related.id===overlay.id)
assert.equal((await overlaps()).length,0)
grid.insertRow(3)
grid.setRowHeight(3,50)
assert.equal(grid.height,170)
assert.equal(grid.bounds.height,170)
assert.equal((await overlaps())[0].origin,'new')
overlay.moveLayer('back')
assert.equal((await overlaps()).length,0)
overlay.moveLayer('front')
grid.height=125
assert.equal((await overlaps()).length,0)
grid.insertColumn(3)
grid.setColumnWidth(3,60)
assert.equal(grid.width,400)
grid.deleteColumn(3)
assert.equal(grid.width,340)
grid.insertRow(4)
grid.deleteRow(4)
assert.equal(grid.height,125)
overlay.remove()
page.tables[0].cell(3,1).text='二月'
await saved.save()
const last=(await Presentation.open('report.pptx')).slides.get(1)
assert.equal(last.tables[0].cell(3,1).text,'二月')
assert.equal(last.tables[0].height,125)
assert.equal(last.tables[0].width,340)
last.tables[0].width=510
last.tables[0].setColumnWidth(1,100)
assert.equal(last.tables[0].width,355)
assert.ok((await fs.stat((await last.render()).path)).size>500)
`,
        120000
      )
      const records = await ctx.finalizeRunFileChanges()
      expect(records.map((r) => r.fileName)).toEqual(['report.pptx'])
      expect(records[0].error).toBeUndefined()
      const zip = await JSZip.loadAsync(
        await fs.readFile(path.join(runtime.workspaceRoot, 'report.pptx'))
      )
      const xml = await zip.file('ppt/slides/slide1.xml')!.async('text')
      const frame = elements(await root(zip, 'ppt/slides/slide1.xml'), 'graphicFrame')[0]
      const extent = elements(elements(frame, 'xfrm')[0], 'ext')[0]
      for (const [axis, tag, size, pt] of [
        ['cy', 'tr', 'h', 125],
        ['cx', 'gridCol', 'w', 340]
      ] as const) {
        const sum = elements(frame, tag).reduce(
          (total, node) => total + Number(node.getAttribute(size)),
          0
        )
        expect(sum).toBe(pt * 12700)
        expect(Number(extent.getAttribute(axis))).toBe(sum)
      }
      for (const item of [
        'gridSpan="2"',
        '123456',
        'buChar',
        'gradFill',
        'outerShdw',
        'lnSpc',
        '二月'
      ])
        expect(xml).toContain(item)
      expect(await zip.file('ppt/slides/_rels/slide1.xml.rels')!.async('text')).toContain(
        'https://example.org/'
      )
    },
    assert: async () => {}
  })
}, 180000)
