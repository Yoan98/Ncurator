import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask, sheet } from '../../../../../harness/backend/officeStudy'

const budget = '云枢智服-9月费用预算.xlsx'
const tasks: OfficeTask[] = [
  {
    caseId: 'office-budget-live',
    inputs: ['tests/fixtures/showcase/' + budget],
    outputs: [budget],
    turns: [
      '请在9月费用预算原文件里把市场部的品牌推广费调到 96000 元，保留各项公式、占比和格式。核算部门小计及全公司预算总额并告诉我。',
      '品牌推广费最终按 87500 元，其他预算项目不变。把汇总和部门表再核对一次。'
    ],
    check: async (f, t, a) => {
      const b = await sheet(f, budget),
        base = await sheet(a, budget)
      const n = t === 1 ? 96000 : 87500,
        dept = b.getWorksheet('部门')!,
        summary = b.getWorksheet('汇总')!
      let total = 0
      for (const page of base.worksheets)
        page.eachRow((row) =>
          row.eachCell((c) => {
            const v = b.getWorksheet(page.name)!.getCell(c.address)
            if (c.formula) expect(v.formula).toBe(c.formula)
            else if (page.name === '部门' && Number(c.col) === 3 && typeof c.value === 'number') {
              const amount = Number(c.row) === 4 ? n : c.value
              expect(v.value).toBe(amount)
              total += amount
            }
          })
        )
      expect(dept.getCell('C8').result).toBe(n + 63000)
      expect(summary.getCell('C4').result).toBe(n + 63000)
      expect(summary.getCell('C8').result).toBe(total)
      expect(Number(summary.getCell('D4').result)).toBeCloseTo((n + 63000) / total, 7)
    }
  },
  {
    caseId: 'office-retail-live',
    inputs: ['retail.xlsx'],
    outputs: ['销量.xlsx'],
    turns: [
      '分析 retail.xlsx 的全部交易。只看 France、Germany 和 Portugal，交付销量.xlsx。首张表第一行表头，下面每国一行，A 列用原始英文国名，B 列写全期销量，先只合计 Quantity 大于零的行，不要按客户号或发票过滤。原始明细不动。',
      '改成退货冲减后的净销量，包含所有负数，其他条件不变。直接更新刚才汇总表的 B 列，不动原数据。'
    ],
    check: async (f, t) => {
      // Independent streaming totals over columns H and D of the SHA-pinned source.
      const expected =
        t === 1
          ? { France: 112104, Germany: 119263, Portugal: 16258 }
          : { France: 110480, Germany: 117448, Portugal: 16180 }
      const b = await sheet(f, '销量.xlsx'),
        result: Record<string, number> = {}
      b.worksheets[0].eachRow((r, i) => {
        if (i > 1)
          result[r.getCell(1).text.trim()] = Number(r.getCell(2).result ?? r.getCell(2).value)
      })
      expect(result).toEqual(expected)
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
