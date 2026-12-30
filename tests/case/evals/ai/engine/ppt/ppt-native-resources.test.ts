import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import * as ppt from '@office-kit/pptx'
import JSZip from 'jszip'
import { DOMParser } from '@xmldom/xmldom'
import ExcelJS from 'exceljs'
import { createCanvas } from '@napi-rs/canvas'
import { Presentation } from '../../../../../../src/main/services/documentEngines/ppt'
import { runDocumentScript } from '../../../../../harness/backend/documentRuntime'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'

const sample = 'tests/fixtures/workspace/演示文稿/Q2经营复盘.pptx'
const survey = 'tests/fixtures/workspace/调查报告/y4.pptx'
const imageDeck = 'tests/fixtures/workspace/演示文稿/release.pptx'
const pt = (value: number) => ppt.emu(value * 12700)

async function titledTemplate() {
  const doc = ppt.createPresentation()
  const slide = ppt.addTitleSlide(doc, '概况')
  ppt.setSlideNotes(slide, '演讲备注')
  ppt.setSlideHidden(slide, true)
  const zip = await JSZip.loadAsync(await ppt.savePresentation(doc))
  const xml = await zip.file('docProps/app.xml')!.async('string')
  const groups = ['主题', '幻灯片标题', '其他'].map(
    (label) =>
      `<vt:variant><vt:lpstr>${label}</vt:lpstr></vt:variant><vt:variant><vt:i4>1</vt:i4></vt:variant>`
  )
  zip.file(
    'docProps/app.xml',
    xml.replace(
      '</Properties>',
      `
    <Slides>1</Slides><Notes>1</Notes><HiddenSlides>1</HiddenSlides>
    <HeadingPairs><vt:vector size="6" baseType="variant">${groups.join('')}</vt:vector></HeadingPairs>
    <TitlesOfParts><vt:vector size="3" baseType="lpstr"><vt:lpstr>默认</vt:lpstr><vt:lpstr>概况</vt:lpstr><vt:lpstr>附件</vt:lpstr></vt:vector></TitlesOfParts>
    </Properties>`
    )
  )
  return zip.generateAsync({ type: 'nodebuffer' })
}

async function template() {
  const doc = ppt.createPresentation()
  ppt.setSlideSize(doc, { width: pt(640), height: pt(640) })
  const slide = ppt.addBlankSlide(doc)
  const rect = (x: number) =>
    ppt.addSlideShape(slide, { preset: 'rect', x: pt(x), y: pt(40), w: pt(50), h: pt(50) })
  const inner = ppt.groupShapes([rect(40), rect(140)])
  const outer = ppt.groupShapes([inner, rect(240)])
  ppt.setShapeBounds(outer, { x: pt(80), y: pt(60), w: pt(500), h: pt(100) })
  const title = ppt.addSlideTextBox(slide, {
    text: '收入 4,820 万元',
    x: pt(20),
    y: pt(10),
    w: pt(350),
    h: pt(36)
  })
  ppt.setShapeTextFormat(title, { bold: true, color: '#3377EE' }, { range: { start: 3, end: 8 } })
  ppt.setShapeRunHyperlink(title, 0, 1, 'https://example.org/')
  ppt.setSlideBackgroundGraphicsHidden(ppt.addBlankSlide(doc), true)
  const zip = await JSZip.loadAsync(await ppt.savePresentation(doc))
  const part = 'ppt/slideMasters/slideMaster1.xml'
  const master = await zip.file(part)!.async('string')
  const mark =
    '<p:sp><p:nvSpPr><p:cNvPr id="501" name="Logo"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="254000" y="127000"/><a:ext cx="762000" cy="381000"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>LOGO</a:t></a:r></a:p></p:txBody></p:sp>'
  zip.file(part, master.replace('</p:spTree>', mark + '</p:spTree>'))
  return zip.generateAsync({ type: 'nodebuffer' })
}

describe('AI PPT SDK', () => {
  it('ppt-native-resources', async () => {
    await runBackendCase({
      caseId: 'ppt-native-resources',
      evaluation: 'EV-AI-ENGINE-003',
      domain: 'ai',
      suite: 'engine',
      groups: ['ppt'],
      harnessMode: 'engine-real',
      fixtures: [sample, imageDeck, survey],
      runMode: 'single',
      description: '用真实经营复盘和嵌套组合检查副本、原生资源和对象身份。',
      execute: async (runtime) => {
        const cwd = runtime.workspaceRoot
        const file = (name: string) => path.join(cwd, name)
        const ctx = runtime.createAiRunContext()
        const original = await fs.readFile(runtime.getFixtureWorkspacePath(sample))
        await fs.writeFile(file('original.pptx'), original)
        const surveyBytes = await fs.readFile(runtime.getFixtureWorkspacePath(survey))
        await fs.writeFile(file('survey.pptx'), surveyBytes)
        // Two charts can share style and workbook targets through separate relationships.
        const shared = await JSZip.loadAsync(surveyBytes)
        shared.file(
          'ppt/charts/_rels/chart2.xml.rels',
          await shared.file('ppt/charts/_rels/chart1.xml.rels')!.async('nodebuffer')
        )
        await fs.writeFile(file('shared.pptx'), await shared.generateAsync({ type: 'nodebuffer' }))
        await fs.writeFile(file('titles.pptx'), await titledTemplate())
        await fs.writeFile(file('template.pptx'), await template())
        const pixels = createCanvas(64, 64)
        pixels.getContext('2d').fillRect(0, 0, 64, 64)
        await fs.writeFile(file('square.png'), pixels.toBuffer('image/png'))
        const images = await Presentation.open(runtime.getFixtureWorkspacePath(imageDeck))
        const imagePages = images.inspect().items!
        expect(imagePages).toHaveLength(21)
        for (const page of imagePages)
          expect(page).toMatchObject({ text: '', images: 1, contentType: 'image-only' })
        images.slides.get(1).addTextBox('注释', { x: 10, y: 10, width: 50, height: 24 })
        expect(images.inspect().items![0]).toMatchObject({
          text: '注释',
          images: 1,
          contentType: 'mixed'
        })
        const grouped = ppt.createPresentation()
        const page = ppt.addBlankSlide(grouped)
        const icon = (x: number) =>
          ppt.addSlideImage(page, pixels.toBuffer('image/png'), {
            x: pt(x),
            y: pt(10),
            w: pt(10),
            h: pt(10)
          })
        ppt.groupShapes([icon(10), icon(30)])
        await fs.writeFile(file('grouped.pptx'), await ppt.savePresentation(grouped))
        expect((await Presentation.open(file('grouped.pptx'))).inspect().items![0]).toMatchObject({
          images: 2,
          contentType: 'image-only'
        })
        const base = await Presentation.open(file('template.pptx'))
        const overview = base.inspect()
        if (!('items' in overview) || !overview.items) throw Error('missing slide references')
        const [first, second] = overview.items
        expect(first).toMatchObject({ images: 0, contentType: 'native' })
        expect(second).toMatchObject({ images: 0, contentType: 'empty' })
        const details = base.inspect(first.ref)
        if (!('elements' in details) || !details.elements) throw Error('missing shape references')
        const root = details.elements.find((e) => e.type === 'Group')!
        const script = `import {Presentation} from '@ncurator/ppt'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
const titled=await Presentation.open('titles.pptx')
const copy=titled.slides.get(1).duplicate()
copy.find('概况').one().replace('A & B')
copy.moveTo(1)
await titled.saveAs('two.pptx')
await titled.save()
titled.slides.get(2).remove()
await titled.saveAs('one.pptx')
const deck=await Presentation.open('original.pptx')
const original=deck.slides.get(4)
const duplicate=original.duplicate()
const series=duplicate.charts[0].series[0]
assert.equal(series.values.at(-1),1780)
assert.throws(()=>series.values=[123],{code:'CHART_SIZE_MISMATCH'})
assert.throws(()=>series.values=[1,2,3,4,5,NaN],{code:'INVALID_CHART_VALUES'})
assert.ok(Object.isFrozen(series.values))
series.values=series.values.with(-1,2100)
assert.equal(original.charts[0].series[0].values.at(-1),1780)
assert.equal(series.values.at(-1),2100)
await deck.saveAs('copy.pptx')
const report=await Presentation.open('survey.pptx')
const base=report.slides.get(2)
const chart=base.charts[0]
assert.equal(chart.title,null)
chart.title='A & B'
chart.series[0].color='#156082'
chart.series[0].pointColors=['#156082','#E97132']
const fork=base.duplicate()
assert.equal(fork.charts.length,2)
for (const item of fork.charts) item.remove()
assert.equal(fork.charts.length,0)
const groupedCopy=base.duplicate()
groupedCopy.group(groupedCopy.charts).remove()
assert.equal(groupedCopy.charts.length,0)
groupedCopy.remove()
base.duplicate().remove()
const shared=await Presentation.open('shared.pptx')
shared.slides.get(2).charts[0].remove()
assert.equal(shared.slides.get(2).charts.length,1)
await shared.saveAs('shared-edit.pptx')
await report.saveAs('survey-edit.pptx')
const reopen=await Presentation.open('survey-edit.pptx')
assert.equal(reopen.slides.get(2).charts[0].title,'A & B')
reopen.slides.get(2).charts[0].title='修改后的标题'
await reopen.save()
const square=await Presentation.open('template.pptx')
assert.equal(square.width,640)
assert.equal(square.height,640)
const group=square.get('${root.ref}')
const child=group.children[0].children[0]
assert.deepEqual(child.bounds,{x:80,y:60,width:100,height:100})
assert.equal(child.x,40)
child.text='Q2'
child.fontSize=12
const size=await child.measure()
assert.equal(size.width,50)
assert.equal(size.fits,true)
const slide=square.get('${first.ref}')
const mark=slide.inheritedElements.find(x=>x.text==='LOGO')
assert.equal(mark.source,'master')
assert.deepEqual(mark.bounds,{x:20,y:10,width:60,height:30})
assert.equal(square.slides.get(2).inheritedElements.length,0)
const overlap=async()=> (await square.check()).issues.filter(i=>i.code==='POSSIBLE_OVERLAP'&&i.related.id===mark.id)
assert.equal((await overlap())[0].origin,'existing')
const collision=slide.addTextBox('新标题',mark.bounds)
assert.equal((await overlap()).find(i=>i.id===collision.id).origin,'new')
collision.x=160
assert.ok(!(await overlap()).some(i=>i.id===collision.id))
collision.remove()
const amount=slide.find('4,820').one()
amount.replace('5,060')
amount.setTextStyle({fontSize:17})
slide.setBackground('#FFFDFC')
slide.moveTo(2)
assert.equal(square.get('${root.ref}').id,group.id)
square.get('${second.ref}').remove()
const cover=square.slides.add()
assert.throws(()=>square.get('${second.ref}'),{code:'STALE_REF'})
const icon=slide.addShape({path:'M 0 0 L 240 0 Q 280 60 240 120 L 0 120 Z',x:100,y:180,fill:'#2563EB'})
assert.equal(icon.width,260)
icon.setStroke('#234455',2)
slide.addChart({kind:'column',categories:['A','B'],series:[{name:'量',values:[12,13]}]}, {x:10,y:330,width:500,height:250})
const image=cover.addImage(await readFile('square.png'),{x:0,y:0,width:square.width,height:square.height})
assert.throws(()=>{image.crop={x:0.1}},{code:'INVALID_CROP',details:{relatedApi:'ImageCrop',issues:[{parameter:'options',unsupported:['x']}]}})
image.crop={left:0.1}
image.opacity=0.75
const theme=square.theme
if(theme){
  square.setTheme({accent1:'123456'})
  assert.equal(square.theme.accent1.toUpperCase(),'#123456')
}
if(cover.layoutId){
 const layout=square.layouts.find(l=>l.id===cover.layoutId)
 assert.ok(layout)
 cover.setLayout(layout.id)
}
const heading=cover.addTextBox('期限',{x:square.width-150,y:137,width:180,height:22})
const outOfBounds=async()=> (await square.check()).issues.find(i=>i.code==='OUTSIDE_CANVAS'&&i.id===heading.id)
assert.equal((await outOfBounds()).overflow.right,30)
heading.width-=30
assert.equal(await outOfBounds(),undefined)
heading.remove()
const left=cover.addShape({x:10,y:10,width:30,height:30,preset:'rect'})
const right=cover.addShape({x:90,y:10,width:30,height:30,preset:'ellipse'})
const line=cover.addLine({x:40,y:25},{x:90,y:25},'#335577',1)
assert.equal(line.kind,'Line')
assert.throws(()=>cover.group([left,icon]),{code:'INVALID_GROUP'})
const pair=cover.group([left,right],'节点')
assert.equal(pair.children.length,2)
pair.moveLayer('back')
assert.equal(cover.elements[0].id,pair.id)
image.moveLayer('back')
const parts=pair.ungroup()
assert.equal(parts.length,2)
const secondGroup=cover.group(parts,'流程')
assert.throws(()=>pair.bounds,{code:'DELETED_OBJECT'})
assert.equal(secondGroup.children.length,2)
const transient=cover.addShape({x:1,y:1,width:15,height:15,preset:'rect'})
transient.remove()
cover.addShape({x:20,y:15,width:10,height:10,preset:'rect'})
assert.throws(()=>transient.name,{code:'DELETED_OBJECT'})
await square.saveAs('design.pptx')`
        await runDocumentScript(ctx, cwd, script)
        for (const [name, count] of [
          ['two', 2],
          ['one', 1]
        ] as const) {
          const output = await JSZip.loadAsync(await fs.readFile(file(name + '.pptx')))
          const props = await output.file('docProps/app.xml')!.async('string')
          const doc = new DOMParser().parseFromString(props, 'application/xml')
          for (const key of ['Slides', 'Notes', 'HiddenSlides'])
            expect(doc.getElementsByTagName(key)[0].textContent).toBe(String(count))
          const counts = doc.getElementsByTagNameNS('*', 'i4')
          expect(Array.from(counts, (node) => Number(node.textContent))).toEqual([1, count, 1])
          const titles = doc.getElementsByTagName('TitlesOfParts')[0]
          expect(titles.getElementsByTagNameNS('*', 'vector')[0].getAttribute('size')).toBe(
            String(count + 2)
          )
          expect(
            Array.from(titles.getElementsByTagNameNS('*', 'lpstr'), (node) => node.textContent)
          ).toEqual(count === 2 ? ['默认', 'A & B', '概况', '附件'] : ['默认', 'A & B', '附件'])
        }
        const before = await JSZip.loadAsync(surveyBytes)
        const kept = await JSZip.loadAsync(await fs.readFile(file('shared-edit.pptx')))
        expect(kept.file('ppt/charts/chart1.xml')).toBeNull()
        expect(kept.file('ppt/charts/_rels/chart1.xml.rels')).toBeNull()
        expect(kept.file('ppt/charts/chart2.xml')).not.toBeNull()
        for (const name of [
          'ppt/charts/colors1.xml',
          'ppt/charts/style1.xml',
          'ppt/embeddings/Microsoft_Excel_Worksheet_110_A2F8BCED.xlsx'
        ]) {
          expect(
            (await before.file(name)!.async('nodebuffer')).equals(
              await kept.file(name)!.async('nodebuffer')
            ),
            name
          ).toBe(true)
        }
        const after = await JSZip.loadAsync(await fs.readFile(file('survey-edit.pptx')))
        const resources = /^(ppt\/charts|ppt\/embeddings)\/.+/
        expect(
          after
            .file(resources)
            .map((f) => f.name)
            .sort()
        ).toEqual(
          before
            .file(resources)
            .map((f) => f.name)
            .sort()
        )
        for (const entry of before.file(resources)) {
          if (entry.name === 'ppt/charts/chart1.xml') continue
          expect(
            (await entry.async('nodebuffer')).equals(
              await after.file(entry.name)!.async('nodebuffer')
            ),
            entry.name
          ).toBe(true)
        }
        const edited = await after.file('ppt/charts/chart1.xml')!.async('string')
        expect(edited).toContain('修改后的标题')
        expect(edited).toContain('E97132')
        expect(edited).toContain('156082')
        expect(edited).toContain('externalData r:id="rId3"')
        const ids = (xml: string) =>
          Array.from(
            new DOMParser()
              .parseFromString(xml, 'application/xml')
              .getElementsByTagNameNS('*', 'uniqueId'),
            (el) => el.getAttribute('val')
          )
        expect(ids(edited)).toHaveLength(3)
        expect(ids(edited)).toEqual(
          ids(await before.file('ppt/charts/chart1.xml')!.async('string'))
        )
        expect(await after.file('[Content_Types].xml')!.async('string')).not.toMatch(
          /(?:chart|style|colors)\d+-copy/i
        )
        expect(
          await after.file('ppt/slides/_rels/slide16.xml.rels')!.async('string')
        ).not.toContain('/chart')
        const bytes = await fs.readFile(file('copy.pptx'))
        const deck = await ppt.loadPresentation(bytes)
        const pages = ppt.getSlides(deck)
        const series = (slide: ppt.SlideData) => ppt.getSlideCharts(slide)[0].spec!.series[0]
        expect(series(pages[3]).values.at(-1)).toBe(1780)
        expect(series(pages.at(-1)!).values.at(-1)).toBe(2100)
        expect(series(pages.at(-1)!).color).toBe(series(pages[3]).color)
        const zip = await JSZip.loadAsync(bytes)
        const cells = await Promise.all(
          zip.file(/^ppt\/embeddings\/.+\.xlsx$/).map(async (entry) => {
            const book = new ExcelJS.Workbook()
            await book.xlsx.load(await entry.async('nodebuffer'))
            return book.worksheets[0].getCell('B7').value
          })
        )
        expect(cells).toHaveLength(4)
        expect(cells).toEqual(expect.arrayContaining([1780, 2100]))
        expect(await fs.readFile(file('original.pptx'))).toEqual(original)
        const design = await ppt.loadPresentation(await fs.readFile(file('design.pptx')))
        expect(ppt.getSlideSize(design)).toMatchObject({ width: pt(640), height: pt(640) })
        const [content, cover] = ppt.getSlides(design)
        const title = ppt
          .getSlideShapes(content)
          .find((sh) => ppt.getShapeText(sh) === '收入 5,060 万元')!
        expect(ppt.getShapeRunFormat(title, 0, 1)).toMatchObject({
          bold: true,
          color: '#3377EE',
          size: 17
        })
        expect(ppt.getShapeRunHyperlink(title, 0, 1)).toBe('https://example.org/')
        expect(ppt.getSlideCharts(content)[0].spec?.series[0].values).toEqual([12, 13])
        expect(
          ppt
            .getSlideShapes(content)
            .some((item) =>
              ppt
                .getShapeCustomGeometry(item)
                ?.paths.some((p) => p.commands.some((c) => c.kind === 'quadBezTo'))
            )
        ).toBe(true)
        expect(ppt.getSlideShapes(cover).some((s) => ppt.getShapeKind(s) === 'connector')).toBe(
          true
        )
        expect(
          ppt
            .getSlideShapes(cover)
            .some((s) => ppt.getShapeKind(s) === 'group' && ppt.getGroupChildren(s).length === 2)
        ).toBe(true)
        const picture = ppt.getSlideShapes(cover)[0]
        expect(ppt.getShapeKind(picture)).toBe('picture')
        expect(ppt.getShapeImageCrop(picture)?.left).toBeCloseTo(0.1)
        expect(ppt.getShapeImageOpacity(picture)).toBeCloseTo(0.75)
        const results = await ctx.finalizeRunFileChanges()
        expect(results.map((record) => record.fileName).sort()).toEqual([
          'copy.pptx',
          'design.pptx',
          'one.pptx',
          'shared-edit.pptx',
          'survey-edit.pptx',
          'two.pptx'
        ])
      },
      assert: async () => {}
    })
  })
})
