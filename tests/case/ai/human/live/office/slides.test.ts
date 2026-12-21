import { slideParts, slideLayout, slideSeries } from '../../../../../harness/backend/officeCharts'
import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  type OfficeTask,
  archive,
  slide,
  slides,
  text,
  xml
} from '../../../../../harness/backend/officeStudy'

const tasks: OfficeTask[] = [
  {
    caseId: 'office-charts-live',
    inputs: ['y4.pptx'],
    outputs: ['y4.pptx'],
    turns: [
      '把 y4.pptx 第 3 页的标题 GREEN PLACES VISITED 改成 WHERE PEOPLE WENT。原地编辑，其他页、图表数据、原有图表可编辑性和版式请保留。',
      '给刚才第 3 页的演讲者备注末尾追加一行“讲解时先说明统计口径”。页面不再改动。'
    ],
    check: async (f, t, a) => {
      const n = 'y4.pptx',
        old = await archive(a, n),
        out = await archive(f, n)
      expect(slides(out)).toHaveLength(15)
      for (let i = 1; i <= 15; i++)
        expect(await slide(out, i)).toBe(
          i === 3
            ? (await slide(old, i)).replace('GREEN PLACES VISITED', 'WHERE PEOPLE WENT')
            : await slide(old, i)
        )
      expect(out.file(/^ppt\/charts\/chart\d+\.xml$/u)).toHaveLength(30)
      expect(out.file(/^ppt\/embeddings\/.*\.xlsx$/u)).toHaveLength(30)
      for (const part of old.file(/^ppt\/(charts\/chart\d+\.xml|embeddings\/.*\.xlsx)$/u)) {
        const other = out.file(part.name)!
        if (part.name.endsWith('.xlsx'))
          expect((await part.async('nodebuffer')).equals(await other.async('nodebuffer'))).toBe(
            true
          )
        else expect(text(await other.async('text'))).toBe(text(await part.async('text')))
      }
      if (t === 2) {
        const rel = await xml(out, 'ppt/slides/_rels/slide3.xml.rels')
        const notes = rel.match(/notesSlides\/notesSlide\d+\.xml/u)?.[0]
        expect(text(await xml(out, 'ppt/' + notes))).toContain('讲解时先说明统计口径')
      }
    }
  },
  {
    caseId: 'office-images-live',
    inputs: ['release.pptx'],
    outputs: ['release.pptx'],
    turns: [
      '读一下 release.pptx 里的财报。保留前面的原页，在同一个文件末尾加一页可编辑的中文摘要，标题“季度速览”，列出当季营收和同比增幅，金额以亿美元为单位，注明是哪一季。',
      '只把最后一页标题换成“经营要点”，保留你刚才整理的数字和原来的财报页。'
    ],
    check: async (f, t, a) => {
      const n = 'release.pptx',
        old = await archive(a, n),
        out = await archive(f, n)
      expect(slides(out)).toHaveLength(22)
      const last = await slide(out, 22)
      expect(last).toContain(t === 1 ? '季度速览' : '经营要点')
      expect(last.replaceAll(',', '')).toMatch(/764|763\.|76[.]4/u)
      expect(last).toMatch(/18(?:\.0+)?\s*%/u)
      expect(last).toMatch(/Q4|第四季|四季度/iu)
      for (let i = 1; i <= 21; i++) {
        const bytes = async (z: typeof old) => {
          const rel = await xml(z, 'ppt/slides/_rels/slide' + i + '.xml.rels')
          const p = rel.match(/media\/[^"]+/u)?.[0]
          return z.file('ppt/' + p)!.async('nodebuffer')
        }
        expect((await bytes(old)).equals(await bytes(out))).toBe(true)
      }
    }
  },
  {
    caseId: 'office-chart-copy-live',
    inputs: ['y4.pptx'],
    outputs: ['y4.pptx'],
    turns: [
      '在y4.pptx 末尾插入第 6 页的独立副本，标题改成 QUALITY REVIEW。保留原生图表和版式，之后编辑副本数据不要牵连原页。',
      '只改副本，图表中 Improved quality、No Change、Reduced quality 依次变成 47%、32%、21%。页内另写出的三个百分数也要对应更新，保留图表可编辑，原 15 页不改。'
    ],
    check: async (f, t, a) => {
      const old = await archive(a, 'y4.pptx'),
        out = await archive(f, 'y4.pptx')
      const src = await slideParts(old),
        pages = await slideParts(out)
      expect(pages).toHaveLength(16)
      const content = async (zip: typeof old, parts: string[]) =>
        Promise.all(parts.map(async (part) => text(await xml(zip, part)).replace(/\s/gu, '')))
      const original = await content(old, src),
        actual = await content(out, pages)
      expect(actual.slice(0, 15)).toEqual(original)
      let title = original[5].replace('QUALITYOFLOCALGREENSPACES', 'QUALITYREVIEW')
      if (t === 2) title = title.replace('42%', '47%').replace('35%', '32%').replace('23%', '21%')
      expect(actual[15]).toBe(title)
      expect(await slideLayout(out, pages[15])).toEqual(await slideLayout(out, pages[5]))
      const [base] = await slideSeries(old, src[5]),
        [source] = await slideSeries(out, pages[5]),
        [copy] = await slideSeries(out, pages[15])
      expect(source.data).toEqual(base.data)
      expect(copy.chart).not.toBe(source.chart)
      expect(copy.workbook).not.toBe(source.workbook)
      expect(copy.kind).toBe(base.kind)
      const values = t === 1 ? [0.42, 0.35, 0.23] : [0.47, 0.32, 0.21]
      expect(copy.data).toEqual({ ...base.data, values, embeddedValues: values })
    }
  },
  {
    caseId: 'office-inspection-live',
    inputs: [
      'tests/fixtures/workspace-scenarios/office-inspection-live/季度用量.xlsx',
      'tests/fixtures/workspace-scenarios/office-inspection-live/简讯.docx'
    ],
    outputs: ['巡检报告.pptx'],
    turns: [
      '依据季度用量.xlsx 和简讯.docx 做一份 3 页中文汇报，文件名为“巡检报告.pptx”。第 1 页给出三季度和四季度合计及趋势，第 2 页用可编辑柱形图比较四个运营区的四季度次数，第 3 页列出简讯的原因和行动建议。',
      '海城四季度已核实为 690 次。在原报告内同步更正合计、趋势、图表和结论，仍然三页，保留可编辑图表。两个来源文件不改。'
    ],
    check: async (f, t) => {
      const zip = await archive(f, '巡检报告.pptx'),
        pages = await slideParts(zip)
      expect(pages).toHaveLength(3)
      const first = text(await xml(zip, pages[0])).replace(/[,，\s]/gu, '')
      const last = text(await xml(zip, pages[2]))
      expect(first).toContain('2286')
      expect(first).toContain(t === 1 ? '2246' : '2446')
      expect(first).not.toContain(t === 1 ? '2446' : '2246')
      expect(first).toMatch(
        t === 1
          ? /降|回落|减少|下滑|下行|下跌|走低|低于|缩减|[−↓-]/u
          : /升|增加|增长|上行|高于|回暖|反弹|上涨|上扬|[+↑]/u
      )
      expect(last).toContain('海城')
      expect(last).toContain('升级')
      expect(last).toContain('河西')
      expect(last).toMatch(/查|回落|复核|排|下降|核实|关注|异常/u)
      const required = [
        ['溪北', 620],
        ['河西', 576],
        ['海城', t === 1 ? 490 : 690],
        ['南湾', 560]
      ] as const
      const bars = (await slideSeries(zip, pages[1])).filter((s) => s.kind === 'barChart')
      expect(
        bars.some(
          ({ data }) =>
            data.labels.length === 4 &&
            data.embeddedLabels.length === 4 &&
            data.values.length === 4 &&
            data.embeddedValues.length === 4 &&
            required.every(([region, value]) =>
              data.labels.some(
                (label, i) =>
                  label.includes(region) &&
                  String(data.embeddedLabels[i]).includes(region) &&
                  data.values[i] === value &&
                  data.embeddedValues[i] === value
              )
            )
        )
      ).toBe(true)
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
