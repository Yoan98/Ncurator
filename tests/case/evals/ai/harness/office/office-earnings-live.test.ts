import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { archive } from '../../../../../harness/backend/officeFiles'
import {
  slideParts,
  slideTextOnCanvas,
  barPoints,
  checkOriginalPages,
  speakerNotes
} from '../../../../../harness/backend/officeCharts'

const deck = 'Q2经营复盘.pptx'
// PDF pages 7 and 24 report millions of yuan. Compare in 亿元 at the precision shown.
const revenue = 1050187 / 100
const fourth = 255521 / 100
function checkRevenue(text: string) {
  expect(text).toMatch(/Q4|第四(?:财)?季|四季度|4季度|10[-至—]12月/iu)
  expect(text).toMatch(/(?<![\d.\-−])0\.90*%/u)
  expect(text).toMatch(/亿(?!美元|港元|欧元)/u)
  const amounts = [...text.matchAll(/(?<![\d.])\d+(?:\.(\d+))?(?![\d.%])/gu)]
  for (const n of [revenue, fourth]) {
    expect(
      amounts.some(
        ([value, fraction]) => Number(value) === Number(n.toFixed(fraction?.length ?? 0))
      ),
      '营业收入（亿元）' + n
    ).toBe(true)
  }
}

const task: OfficeTask = {
  caseId: 'office-earnings-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: ['演示文稿/中国移动2025年年度报告摘要.pdf', '演示文稿/' + deck],
  turns: [
    {
      request:
        '从中国移动 2025 年年报摘要里查一下全年营业收入、同比和第四季度营业收入，统一用亿元，告诉我四个季度加起来和全年对不对得上，先别改文件。',
      writes: []
    },
    {
      request:
        '在 Q2经营复盘.pptx 原稿末尾加一页可编辑的“中国移动年度对标”，标明年份、全年营业收入及同比、第四季度营业收入，单位亿元。保留公司原来的页面。',
      writes: [deck]
    },
    {
      request:
        '再加一页“情景测算”，用可编辑柱形图对比中国移动第四季度营业收入和假设增长 10% 后的金额，单位亿元。',
      writes: [deck]
    },
    {
      request: '假设改为增长 5%，同步改图和说明，把“仅供内部讨论”放进这页演讲者备注。',
      writes: [deck]
    }
  ],
  check: async (f, t, a, answer) => {
    if (t === 1) {
      const reply = answer
        .replace(/[,，*]/gu, '')
        .replaceAll('％', '%')
        .replace(/\s+%/gu, '%')
        .replace(/Q\s*4/giu, '四季度')
      checkRevenue(reply)
      expect(reply).not.toMatch(/不一致|对不上|不相符|不相等|不吻合/u)
      expect(reply).toMatch(
        /一致|相符|相等|吻合|对得上|对上了|相同|无差|没有差|差[异额值]为?0|持平|匹配/u
      )
      return
    }
    const source = await archive(a, deck)
    const out = await archive(f, deck)
    const count = (await slideParts(source)).length
    const parts = await slideParts(out)
    expect(parts).toHaveLength(count + (t === 2 ? 1 : 2))
    await checkOriginalPages(source, out)
    const summary = await slideTextOnCanvas(out, parts[count], undefined, ' ')
    expect(summary).toContain('中国移动年度对标')
    expect(summary).toContain('2025')
    checkRevenue(summary)
    if (t === 2) return
    const page = parts[count + 1]
    const scenario = await slideTextOnCanvas(out, page, undefined, ' ')
    expect(scenario).toContain('情景测算')
    expect(scenario).toMatch(/亿(?!美元|港元|欧元)/u)
    expect(scenario).toMatch(t === 3 ? /(?<![\d.])10(?:\.0+)?%/u : /(?<![\d.])5(?:\.0+)?%/u)
    const values = (await barPoints(out, [page])).map((point) => point.value)
    expect(values).toHaveLength(2)
    const [actual, projected] = values.sort((x, y) => x - y)
    expect(Math.abs(actual - fourth)).toBeLessThan(0.5)
    expect(Math.abs(projected - fourth * (t === 3 ? 1.1 : 1.05))).toBeLessThanOrEqual(0.51)
    if (t === 4) {
      expect(scenario).not.toMatch(/(?<![\d.])10(?:\.0+)?%/u)
      expect(await speakerNotes(out, page)).toContain('仅供内部讨论')
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
