import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { archive } from '../../../../../harness/backend/officeFiles'
import {
  slideParts,
  slideTextOnCanvas,
  chartValues,
  checkOriginalPages,
  speakerNotes
} from '../../../../../harness/backend/officeCharts'

const task: OfficeTask = {
  caseId: 'office-earnings-live',
  inputs: ['演示文稿/release.pptx'],
  turns: [
    { request: '读一下演示文稿里的季度财报，告诉我季度、营收和同比增幅，先不改。', writes: [] },
    {
      request: '在原稿最后加一页可编辑的中文“季度速览”，营收用亿美元，写明季度和同比，原页保留。',
      writes: ['release.pptx']
    },
    {
      request:
        '再加一页“情景测算”，用可编辑柱形图对比本季营收和假设增长 10% 后的营收，金额用亿美元。',
      writes: ['release.pptx']
    },
    {
      request: '假设改为增长 5%，同步改图和说明，把“仅供内部讨论”放进这页演讲者备注。',
      writes: ['release.pptx']
    }
  ],
  check: async (f, t, a, answer) => {
    const quarter = /Q4|第四(?:财)?季|四季度/iu
    const growth = /18(?:\.0+)?[%％]/u
    if (t === 1) {
      const reply = answer.replace(/[\s,*，]/gu, '')
      expect(reply).toMatch(quarter)
      expect(reply).toMatch(growth)
      expect(reply).toMatch(/76(?:4(?:\.0+)?|3\.\d+)亿|76\.(?:4|3\d)(?:B|十亿)|76[34]\d{8}/iu)
      return
    }
    const source = await archive(a, 'release.pptx')
    const out = await archive(f, 'release.pptx')
    const parts = await slideParts(out)
    expect(parts).toHaveLength(t === 2 ? 22 : 23)
    await checkOriginalPages(source, out)
    const summary = await slideTextOnCanvas(out, parts[21])
    expect(summary).toContain('季度速览')
    expect(summary).toMatch(quarter)
    expect(summary).toMatch(growth)
    expect(summary).toMatch(/764|763\.\d+/u)
    expect(summary).toContain('亿')
    if (t === 2) return
    const page = parts[22]
    const scenario = await slideTextOnCanvas(out, page)
    expect(scenario).toContain('情景测算')
    expect(scenario).toMatch(t === 3 ? /10(?:\.0+)?[%％]/u : /(?<!\d)5(?:\.0+)?[%％]/u)
    const values = await chartValues(out, page, true)
    expect(values).toHaveLength(2)
    const [actual, projected] = values.sort((x, y) => x - y)
    expect(Math.abs(actual - 764)).toBeLessThan(0.5)
    expect(Math.abs(projected - actual * (t === 3 ? 1.1 : 1.05))).toBeLessThanOrEqual(0.51)
    if (t === 4) {
      expect(scenario).not.toMatch(/10(?:\.0+)?[%％]/u)
      expect(await speakerNotes(out, page)).toContain('仅供内部讨论')
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
