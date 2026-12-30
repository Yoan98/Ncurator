import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { sheet, archive } from '../../../../../harness/backend/officeFiles'
import {
  slideParts,
  slideTextOnCanvas,
  barPoints
} from '../../../../../harness/backend/officeCharts'

const years = [2024, 2025]
const reports = ['收入支出决算总表', '收入决算表', '支出决算表']
const tail = /(?<![\d.])(?:0?\.010*万|100(?:\.0+)?元)/u
const task: OfficeTask = {
  caseId: 'office-annual-live',
  evaluation: 'EV-AI-HARNESS-004',
  inputs: years.flatMap((year) =>
    reports.map((report) => '部门决算/' + year + '/' + year + '年' + report + '.xlsx')
  ),
  turns: [
    {
      request:
        '用部门决算目录里 2024 年的三张表做决算核对.xlsx。首表按年度、本年收入、本年支出、基本支出、项目支出、项目支出占比列示，一年一行，金额用万元，占比用公式。核对总表和两张明细表，告诉我是否一致。留一份换年度目录就能复用的汇总.mjs。',
      writes: ['决算核对.xlsx', '汇总.mjs']
    },
    {
      request:
        '用原来的脚本处理 2025 年，追加到同一份表，别改脚本。再核对一下今年的收支和支出分项，有尾差就说明金额，别改原数。',
      writes: ['决算核对.xlsx']
    },
    {
      request:
        '做一份决算简报.pptx，用可编辑柱形图对比两年项目支出，标出各年金额和占当年支出的比例，百分比保留一位小数，注明尾差。',
      writes: ['决算简报.pptx']
    }
  ],
  checkAnswer(t, answer) {
    const reply = answer.replace(/[\s,*，]/gu, '')
    if (t === 1) {
      expect(reply).not.toMatch(/不一致|不相符|对不上/u)
      expect(reply).toMatch(
        /一致|相符|吻合|相等|相同|无差|没有差|对得上|平衡|核对无误|匹配|差[异额值]为?0/u
      )
    }
    if (t === 2) expect(reply).toMatch(tail)
  },
  check: async (f, t, a, _answer, previous) => {
    const script = f.get('汇总.mjs')!
    expect(script.toString().trim()).toMatch(/xlsx|excel|workbook/iu)
    if (t > 1) expect(script.equals(previous.get('汇总.mjs')!)).toBe(true)
    const table = (await sheet(f, '决算核对.xlsx')).worksheets[0]
    const rows = table
      .getRows(1, table.rowCount)!
      .filter((row) => /^\d{4}年?$/u.test(row.getCell(1).text.trim()))
    expect(rows).toHaveLength(Math.min(t, 2))
    const amounts = new Map<number, number>()
    const shares = new Map<number, number>()
    const labels: string[] = []
    for (const year of years.slice(0, t)) {
      const [total, income, expense] = await Promise.all(
        reports.map(
          async (report) => (await sheet(a, year + '年' + report + '.xlsx')).worksheets[0]
        )
      )
      // Read the published totals, not a sum of nested categories. In 2025 amounts are stored as text.
      const received = Number(income.getCell('E9').value)
      const spent = Number(expense.getCell('E9').value)
      const basic = Number(expense.getCell('F9').value)
      const project = Number(expense.getCell('G9').value)
      expect(Number(total.getCell('C33').value)).toBe(received)
      expect(Number(total.getCell('F33').value)).toBe(spent)
      const row = rows.find((r) => parseInt(r.getCell(1).text, 10) === year)!
      for (const [i, n] of [received, spent, basic, project].entries()) {
        const cell = row.getCell(i + 2)
        expect(cell.formula ? cell.result : cell.value).toBeCloseTo(n, 2)
      }
      const share = row.getCell(6)
      const formula = share.formula?.replaceAll('$', '').toUpperCase()
      expect(formula).toContain('E' + row.number)
      expect(formula).toContain('C' + row.number)
      expect(share.result).toBeCloseTo(project / spent, 3)
      amounts.set(year, project)
      shares.set(year, project / spent)
      labels.push(String(year), String(project), ((100 * project) / spent).toFixed(1) + '%')
    }
    if (t !== 3) return
    const out = await archive(f, '决算简报.pptx')
    const slides = await slideParts(out)
    const visible = (
      await Promise.all(slides.map((p) => slideTextOnCanvas(out, p, undefined, ' ')))
    ).join(' ')
    for (const label of labels) expect(visible).toContain(label)
    expect(visible).toMatch(tail)
    const bars = await barPoints(out, slides)
    // A separate percentage chart is valid, but it cannot replace the two-year amount chart.
    let hasAmounts = false
    for (const chart of new Set(bars.map((point) => point.chart))) {
      const points = bars.filter((point) => point.chart === chart)
      expect(points).toHaveLength(years.length)
      const matches = (expected: Map<number, number>, scale = 1, tolerance = 0) =>
        years.every((year) =>
          points.some(({ label, value }) => {
            const labelYear = label.match(/20\d{2}/u)?.[0]
            return (
              (!labelYear || labelYear === String(year)) &&
              Math.abs(value * scale - expected.get(year)!) <= tolerance
            )
          })
        )
      if (matches(amounts)) hasAmounts = true
      else expect(matches(shares, 1, 0.0005) || matches(shares, 0.01, 0.0005), chart).toBe(true)
    }
    expect(hasAmounts).toBe(true)
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
