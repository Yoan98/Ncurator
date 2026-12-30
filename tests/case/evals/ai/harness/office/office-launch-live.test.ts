import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { archive, elements, root } from '../../../../../harness/backend/officeFiles'
import { slideParts, slideTextOnCanvas } from '../../../../../harness/backend/officeCharts'

const task: OfficeTask = {
  caseId: 'office-launch-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: [],
  turns: [
    {
      request:
        '为松墨 S1 离线录音笔做一份给经销商看的发布会.pptx，用五页依次讲产品、嘈杂环境的痛点、离线转写和双麦降噪、录音到导出纪要的三步演示、首发信息。定价 699 元，9 月 18 日首发，讲解文字要能编辑。',
      writes: ['发布会.pptx']
    },
    {
      request: '只改末页，首发改为 9 月 25 日，定价 649 元，撤掉旧信息。',
      writes: ['发布会.pptx']
    },
    {
      request: '再加一页试点预算，用可编辑表格列出调研 18000、设计 32000、投放 42000 元和合计。',
      writes: ['发布会.pptx']
    },
    {
      request:
        '抽出发布会的产品首页和试点预算页做一份两页的渠道简报.pptx，保留原版式。预算表增加培训费 8000 元，更新合计，表格最上方合并一行写“渠道预算”，原稿不动。',
      writes: ['渠道简报.pptx']
    }
  ],
  check: async (f, t, _a, _answer, previous) => {
    const name = '发布会.pptx'
    const z = await archive(f, name)
    const parts = await slideParts(z)
    expect(parts).toHaveLength(t >= 3 ? 6 : 5)
    const pages = await Promise.all(parts.map((part) => slideTextOnCanvas(z, part)))
    expect(pages[0]).toContain('松墨S1')
    expect(pages[1]).toMatch(/嘈杂|吵|噪|听不清|听漏|纪要|记录/u)
    expect(pages[2]).toMatch(/离线/u)
    expect(pages[2]).toMatch(/双麦/u)
    expect(pages[3]).toMatch(/导出/u)
    expect(pages[4]).toContain(t === 1 ? '699' : '649')
    expect(pages[4]).toMatch(t === 1 ? /9[月./-]18/u : /9[月./-]25/u)
    if (t >= 2) expect(pages[4]).not.toMatch(/699|9[月./-]18/u)
    expect(pages[2]).toMatch(/转写|转录|转文/u)
    expect(pages[2]).toContain('降噪')
    expect(pages[3]).toMatch(/录音|录制|采集/u)
    if (t >= 2) {
      const before = await archive(previous, name)
      const keep = t === 2 ? 4 : 5
      const original = (await slideParts(before)).slice(0, keep)
      expect(pages.slice(0, keep)).toEqual(
        await Promise.all(original.map((part) => slideTextOnCanvas(before, part)))
      )
    }
    if (t === 4) {
      const brief = await archive(f, '渠道简报.pptx')
      const slides = await slideParts(brief)
      expect(slides).toHaveLength(2)
      expect(await slideTextOnCanvas(brief, slides[0])).toBe(pages[0])
      const layout = (page: Element) =>
        elements(page, 'xfrm').map((e) =>
          ['off', 'ext'].map((tag, i) => {
            const node = elements(e, tag)[0]
            return (i ? ['cx', 'cy'] : ['x', 'y']).map((attr) => node?.getAttribute(attr))
          })
        )
      expect(layout(await root(brief, slides[0]))).toEqual(layout(await root(z, parts[0])))
      const visible = await slideTextOnCanvas(brief, slides[1], 'tbl')
      expect(visible).toContain('渠道预算')
      expect(visible).not.toContain('92000')
      const table = elements(await root(brief, slides[1]), 'tbl').find((e) =>
        elements(e, 'tr')[0].textContent?.includes('渠道预算')
      )
      if (!table) throw Error('Missing channel budget table')
      const [title, ...items] = elements(table, 'tr')
      const columns = elements(table, 'gridCol').length
      expect(columns).toBeGreaterThan(1)
      expect(Number(elements(title, 'tc')[0].getAttribute('gridSpan'))).toBe(columns)
      const rows = items.map((item) =>
        elements(item, 'tc').map((cell) => cell.textContent?.replace(/[\s,，]/gu, '') ?? '')
      )
      for (const [label, amount] of [
        ['调研', '18000'],
        ['设计', '32000'],
        ['投放', '42000'],
        ['培训', '8000'],
        ['合计|总计|总额|总预算', '100000']
      ]) {
        const match = rows.find((row) => row.some((cell) => new RegExp(label).test(cell)))
        expect(
          match?.some((cell) => Number(cell.replace(/[^0-9.-]/gu, '')) === Number(amount)),
          label
        ).toBe(true)
      }
    }
    if (t >= 3) {
      const table = await slideTextOnCanvas(z, parts[5], 'tbl')
      for (const value of ['调研', '设计', '投放', '18000', '32000', '42000', '92000'])
        expect(table).toContain(value)
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
