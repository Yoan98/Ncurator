import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { archive } from '../../../../../harness/backend/officeFiles'
import { slideParts, slideTextOnCanvas } from '../../../../../harness/backend/officeCharts'

const task: OfficeTask = {
  caseId: 'office-launch-live',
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
    }
  ],
  check: async (f, t, _a, _answer, previous) => {
    const name = '发布会.pptx'
    const z = await archive(f, name)
    const parts = await slideParts(z)
    expect(parts).toHaveLength(t === 3 ? 6 : 5)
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
    if (t === 3) {
      const table = await slideTextOnCanvas(z, parts[5], 'tbl')
      for (const value of ['调研', '设计', '投放', '18000', '32000', '42000', '92000'])
        expect(table).toContain(value)
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
