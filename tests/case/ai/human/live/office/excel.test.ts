import { workbookBars } from '../../../../../harness/backend/officeCharts'
import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  type OfficeTask,
  sheet,
  archive,
  checkQuote
} from '../../../../../harness/backend/officeStudy'

const tasks: OfficeTask[] = [
  {
    caseId: 'office-quote-live',
    inputs: ['quote.xlsx'],
    outputs: ['quote.xlsx'],
    turns: [
      '帮我核采购报价，在 quote.xlsx 厨房设备报价清单中把第一项双星洗碗池柜的单价填成 1280 元，其他单价别填。直接更新原表，保留图片和所有原公式。告诉我这一项合价，以及总报价单有没有坏引用，别猜总价。',
      '这项临时改成每台 1460 元，再更新原表并核算。已有的问题不要擅自修复，图片、隐藏表和别的报价保持原样。'
    ],
    check: checkQuote
  },
  {
    caseId: 'office-net-live',
    inputs: ['tests/fixtures/workspace/经营周报.xlsx'],
    outputs: ['经营周报.xlsx'],
    turns: [
      '直接在经营周报.xlsx 新增工作表“地区净额”，把订单明细全部月份按区域汇总。A 列写区域，B 列用公式算实际销售额扣除退货后的合计，一行一个区域，第一行是表头。保留原表。',
      '把订单明细第 3 行那笔华北订单退货金额改为 3750 元，更新刚才的地区净额，其他明细不要变。'
    ],
    check: async (f, t, a) => {
      const n = '经营周报.xlsx',
        before = await sheet(a, n),
        after = await sheet(f, n)
      const target = after.getWorksheet('地区净额')!,
        expected = new Map<string, number>()
      before.getWorksheet('订单明细')!.eachRow((row, i) => {
        if (i === 1) return
        const values = row.values as (string | number)[]
        if (t === 2 && i === 3) values[5] = 3750
        expect(after.getWorksheet('订单明细')!.getRow(i).values).toEqual(values)
        const key = String(values[2])
        expected.set(key, (expected.get(key) || 0) + Number(values[4]) - Number(values[5]))
      })
      const actual = new Map<string, number>()
      target.eachRow((r, i) => {
        if (i > 1 && expected.has(r.getCell(1).text.trim())) {
          expect(r.getCell(2).formula).toBeTruthy()
          actual.set(r.getCell(1).text.trim(), Number(r.getCell(2).result))
        }
      })
      expect(actual).toEqual(expected)
    }
  },
  {
    caseId: 'office-settlement-live',
    inputs: ['tests/fixtures/workspace-scenarios/office-settlement-live/对账流水.xlsx'],
    outputs: ['结算.xlsx'],
    turns: [
      '用对账流水.xlsx 创建结算.xlsx，原件别改。首张表 A1:C5 含一行表头，依次按华南、华东、西北、东北列出区域、入账总额及占比。只算类型为入账的行。占比保留一位百分数，使用公式。用这四行的金额做一张可编辑柱形图。',
      '改算净入账金额，退款冲减，撤销不计。更新同一张表的金额、表头、占比和图表，保留行序及原生图表。'
    ],
    check: async (f, t, a) => {
      const input = (await sheet(a, '对账流水.xlsx')).worksheets[0]
      const output = (await sheet(f, '结算.xlsx')).worksheets[0]
      const regions = ['华南', '华东', '西北', '东北']
      const amounts = regions.map(() => 0)
      input.eachRow((row, index) => {
        if (index === 1) return
        const region = regions.indexOf(row.getCell(2).text)
        const type = row.getCell(3).text
        const sign = type === '入账' ? 1 : t === 2 && type === '退款' ? -1 : 0
        amounts[region] += Number(row.getCell(4).value) * sign
      })
      const sum = amounts.reduce((s, n) => s + n, 0)
      for (const key of ['A1', 'B1', 'C1']) expect(output.getCell(key).text.trim()).toBeTruthy()
      if (t === 2) expect(output.getCell('B1').text).toContain('净')
      for (const [i, amount] of amounts.entries()) {
        const row = output.getRow(i + 2)
        expect(row.getCell(1).text).toBe(regions[i])
        const value = row.getCell(2)
        expect(value.formula ? value.result : value.value).toBeCloseTo(amount, 5)
        const percent = row.getCell(3)
        expect(percent.formula).toBeTruthy()
        expect(percent.numFmt).toMatch(/0\.0\s*%/u)
        const ratio = amount / sum
        expect(percent.result).toBeCloseTo(
          /ROUND\(.+,\s*3\)/iu.test(percent.formula) ? Math.round(ratio * 1000) / 1000 : ratio,
          6
        )
      }
      const bars = await workbookBars(await archive(f, '结算.xlsx'))
      const target = bars.filter((b) => b.ref === output.name + '!B2:B5')
      expect(target.length).toBeGreaterThan(0)
      for (const bar of target) if (bar.cache.length) expect(bar.cache.map(Number)).toEqual(amounts)
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
