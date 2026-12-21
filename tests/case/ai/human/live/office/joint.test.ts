import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  study,
  headerFooter,
  type OfficeTask,
  archive,
  slides,
  slide,
  sheet,
  body,
  text,
  xml
} from '../../../../../harness/backend/officeStudy'

const tasks: OfficeTask[] = [
  {
    caseId: 'office-bid-live',
    inputs: ['purchase.docx', 'quote.xlsx'],
    outputs: ['响应.docx', '试算.xlsx'],
    turns: [
      '这里有一份采购文件 purchase.docx 和一份独立的价格清单 quote.xlsx。做个内部演练，借用采购文件的项目编号和厨房清单的前两项及数量，别把清单当成实际招标范围。双星洗碗池柜单价 1280 元，挂墙电热开水器 960 元。在试算.xlsx 写项目编号和两行明细，用公式计算分项金额及合计。再交一份简短的响应.docx，列出项目编号、两项名称和对应的分项金额、合计，注明仅作演练。两个原件都别动。',
      '开水器谈到 850 元了。同步更新刚才交付的两份文件，保留公式、项目编号和演练说明。'
    ],
    check: async (f, t) => {
      const price = t === 1 ? 960 : 850,
        expected = [2560, price, 2560 + price]
      const b = await sheet(f, '试算.xlsx'),
        nums: number[] = [],
        values: string[] = []
      for (const s of b.worksheets)
        s.eachRow((row) =>
          row.eachCell((c) => {
            values.push(c.text)
            if (c.formula) nums.push(Number(c.result))
          })
        )
      for (const n of expected) expect(nums).toContain(n)
      const summary = text(await body(f, '响应.docx')).replace(/[,，\s]/gu, '')
      for (const n of expected) expect(summary).toContain(String(n))
      for (const label of ['GDCS-HQ2026-724', '双星洗碗池柜', '挂墙电热开水器']) {
        expect(values.join('')).toContain(label)
        expect(summary).toContain(label)
      }
      expect(summary).toContain('演练')
    }
  },
  {
    caseId: 'office-annual-live',
    inputs: ['y4.pptx', 'y5.xlsx'],
    outputs: ['续报.pptx'],
    turns: [
      '请用 y5.xlsx 续编 y4.pptx，另存为续报.pptx。前面的页面不动，最后追加一页可编辑的中文年度对照。用 Visits to green spaces 表中 Any visits 的年度统计，对比 Year 4 和 Year 5。请用原生图表，页面上另写清两年的百分数，保留一位小数。别用最后一个月的数据。',
      '给新增页再补上两个年度各自的未加权样本数，保留之前的图表和对照数字，其他页不动。'
    ],
    check: async (f, t, a) => {
      const b = await sheet(a, 'y5.xlsx'),
        s = b.getWorksheet('Visits to green spaces')!
      const out = await archive(f, '续报.pptx'),
        before = await archive(a, 'y4.pptx')
      expect(slides(out)).toHaveLength(16)
      for (let i = 1; i <= 15; i++) expect(await slide(out, i)).toBe(await slide(before, i))
      expect(await xml(out, 'ppt/slides/slide16.xml')).toMatch(/<c:chart\b/u)
      const last = (await slide(out, 16)).replace(/[\s,，]/gu, '')
      for (const col of ['AP', 'BC']) {
        expect(last).toContain((Number(s.getCell(col + '10').value) * 100).toFixed(1) + '%')
        if (t === 2) expect(last).toContain(String(s.getCell(col + '7').value))
      }
    }
  },
  {
    caseId: 'office-orders-live',
    inputs: [
      'tests/fixtures/workspace-scenarios/office-orders-live/出库.xlsx',
      'tests/fixtures/workspace-scenarios/office-orders-live/交付摘要.docx'
    ],
    outputs: ['出库.xlsx', '交付摘要.docx'],
    turns: [
      '只算出库.xlsx 中状态为完成的订单。新增“交付汇总”表，A1:D5 含一行表头，按华南、华东、西北、东北顺序列站点、订单数、设备台数、应收款（数量乘单价）。将汇总数和台数最多的站点填到交付摘要.docx 原来的四处占位符中，保留原文和页脚。',
      '订单 D008 和 D026 临时取消，把原表的这两个状态改为“取消”，同步更新汇总和 Word 说明，其他记录、表结构和页脚不动。'
    ],
    check: async (f, t, a) => {
      const name = '出库.xlsx',
        summary = '交付摘要.docx'
      const source = (await sheet(a, name)).getWorksheet('出库记录')!
      const out = await sheet(f, name)
      expect(out.worksheets.map((s) => s.name).sort()).toEqual(['出库记录', '交付汇总'].sort())
      const records = out.getWorksheet('出库记录')!,
        totals = out.getWorksheet('交付汇总')!
      const groups = ['华南', '华东', '西北', '东北'].map((station) => ({
        station,
        orders: 0,
        units: 0,
        amount: 0
      }))
      source.eachRow((row, index) => {
        if (index === 1) return
        if (t === 2 && ['D008', 'D026'].includes(row.getCell(1).text)) row.getCell(5).value = '取消'
        if (row.getCell(5).text !== '完成') return
        const group = groups.find((g) => g.station === row.getCell(2).text)!
        const count = Number(row.getCell(3).value)
        group.orders++
        group.units += count
        group.amount += count * Number(row.getCell(4).value)
      })
      expect(records.getSheetValues()).toEqual(source.getSheetValues())
      const cols = [1, 2, 3, 4]
      for (const c of cols) expect(totals.getCell(1, c).text.trim()).toBeTruthy()
      for (const [i, group] of groups.entries()) {
        expect(
          cols.map((c) => {
            const cell = totals.getCell(i + 2, c)
            return cell.formula ? cell.result : cell.value
          })
        ).toEqual([group.station, group.orders, group.units, group.amount])
      }
      const sum = (key: 'orders' | 'units' | 'amount') => groups.reduce((s, g) => s + g[key], 0)
      expect(sum('orders')).toBe(t === 1 ? 84 : 82)
      const expected = text(await body(a, summary))
        .replace('【订单数】', String(sum('orders')))
        .replace('【设备数】', String(sum('units')))
        .replace('【应收款】', String(sum('amount')))
        .replace('【站点】', groups.sort((x, y) => y.units - x.units)[0].station)
      const actual = text(await body(f, summary))
        .replace(/\s/gu, '')
        .replace(/(?<=\d),(?=\d)/gu, '')
        .replace(/(?<=\d)\.0+(?=元|台|笔)/gu, '')
      expect(actual).toBe(expected)
      expect(await headerFooter(f, summary)).toEqual(await headerFooter(a, summary))
    }
  }
]
for (const task of tasks) it(task.caseId, async () => runBackendCase(await study(task)))
