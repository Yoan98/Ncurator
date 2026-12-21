import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { sheet, archive } from '../../../../../harness/backend/officeFiles'
import {
  slideParts,
  checkOriginalPages,
  slideTextOnCanvas,
  chartValues
} from '../../../../../harness/backend/officeCharts'

const task: OfficeTask = {
  caseId: 'office-annual-live',
  inputs: ['调查报告/summary.xlsx', '调查报告/y5.xlsx', '调查报告/y4.pptx'],
  turns: [
    {
      request:
        '用调查报告中的 summary.xlsx 做年度.xlsx，按年列出 Visits to green spaces 的 Any visits 比例和未加权样本数，别混入月份。留一份可换输入的汇总.py。',
      writes: ['年度.xlsx', '汇总.py']
    },
    { request: '用原样保存的脚本处理 y5.xlsx，更新同一份表。', writes: ['年度.xlsx'] },
    {
      request:
        '在上一年度的演示稿基础上另存续报.pptx，最后加一页中文对照，用原生图表比较第四、第五年，标明一位小数的百分比和两年样本数，原页保留。',
      writes: ['续报.pptx']
    }
  ],
  check: async (f, t, a) => {
    const src = (await sheet(a, t === 1 ? 'summary.xlsx' : 'y5.xlsx')).getWorksheet(
      'Visits to green spaces'
    )!
    const annual = ['C', 'P', 'AC', 'AP', 'BC'].slice(0, t === 1 ? 4 : 5).map((col) => ({
      ratio: Number(src.getCell(col + '10').value),
      size: Number(src.getCell(col + '7').value)
    }))
    expect(f.get('汇总.py')!.toString().trim()).toMatch(/xlsx|excel|workbook/iu)
    const table = (await sheet(f, '年度.xlsx')).worksheets[0]
    const rows: string[][] = []
    table.eachRow((row) => {
      const cells: string[] = []
      row.eachCell((cell) =>
        cells.push(String(cell.formula ? cell.result : cell.value).replace(/[,，\s]/gu, ''))
      )
      if (cells.some((v) => /^\d/u.test(v))) rows.push(cells)
    })
    expect(rows).toHaveLength(annual.length)
    for (const [i, { ratio, size }] of annual.entries()) {
      const matches = rows.filter(
        (row) =>
          row.includes(String(size)) &&
          row.some((v) =>
            new RegExp('^(Year|Y|第|年度)?' + (i + 1) + '(年|年度|$|[(（])', 'iu').test(v)
          )
      )
      expect(matches).toHaveLength(1)
      expect(
        matches[0].some(
          (v) =>
            Math.abs((parseFloat(v) > 1 ? parseFloat(v) / 100 : parseFloat(v)) - ratio) < 0.00051
        )
      ).toBe(true)
    }
    if (t < 3) return
    const out = await archive(f, '续报.pptx')
    const parts = await slideParts(out)
    expect(parts).toHaveLength(16)
    await checkOriginalPages(await archive(a, 'y4.pptx'), out)
    const page = parts[15]
    const last = await slideTextOnCanvas(out, page)
    expect(last).toMatch(/[\u4e00-\u9fff]/u)
    const values = await chartValues(out, page)
    expect(values).toHaveLength(2)
    for (const { ratio, size } of annual.slice(-2)) {
      expect(last).toContain((ratio * 100).toFixed(1) + '%')
      expect(last).toContain(String(size))
      expect(values.some((v) => Math.abs((v > 1 ? v / 100 : v) - ratio) < 0.00051)).toBe(true)
    }
  }
}

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
