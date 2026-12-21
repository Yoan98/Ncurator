import { it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { study, type OfficeTask } from '../../../../../harness/backend/officeStudy'
import { sheet, body, text, headerFooter } from '../../../../../harness/backend/officeFiles'

const task: OfficeTask = {
  caseId: 'office-orders-live',
  inputs: ['出库管理/出库.xlsx', '出库管理/交付摘要.docx'],
  turns: [
    {
      request:
        '只统计已完成的出库订单，在原表新增交付汇总，按站点列出订单数、设备台数和应收款，金额按数量乘单价算。',
      writes: ['出库.xlsx']
    },
    {
      request: '把交付摘要里的四处空填好，站点填设备台数最多的那个，保留原文和页脚。',
      writes: ['交付摘要.docx']
    },
    {
      request: 'D008 和 D026 取消了，更新原始状态、汇总和摘要，其他记录不动。',
      writes: ['出库.xlsx', '交付摘要.docx']
    }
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
      if (t === 3 && ['D008', 'D026'].includes(row.getCell(1).text)) row.getCell(5).value = '取消'
      if (row.getCell(5).text !== '完成') return
      const group = groups.find((g) => g.station === row.getCell(2).text)!
      const count = Number(row.getCell(3).value)
      group.orders++
      group.units += count
      group.amount += count * Number(row.getCell(4).value)
    })
    expect(records.getSheetValues()).toEqual(source.getSheetValues())

    let columns = new Map<string, number>()
    const found: string[] = []
    totals.eachRow((row) => {
      if (!columns.size) {
        const header = new Map<string, number>()
        row.eachCell((cell, col) => {
          const label = cell.text
          if (/站点|站名|区域/u.test(label)) header.set('station', col)
          if (/订单|单数|笔数/u.test(label)) header.set('orders', col)
          else if (/设备|台数|数量/u.test(label)) header.set('units', col)
          if (/应收|金额|总价|货款/u.test(label)) header.set('amount', col)
        })
        if (header.size === 4 && new Set(header.values()).size === 4) columns = header
        return
      }
      const station = groups.find(
        (group) => row.getCell(columns.get('station')!).text.trim() === group.station
      )
      if (!station) return
      found.push(station.station)
      for (const key of ['orders', 'units', 'amount'] as const) {
        const cell = row.getCell(columns.get(key)!)
        expect(cell.formula ? cell.result : cell.value).toBe(station[key])
      }
    })
    expect(found.sort()).toEqual(groups.map((g) => g.station).sort())
    if (t === 1) return
    const sum = (key: 'orders' | 'units' | 'amount') => groups.reduce((s, g) => s + g[key], 0)
    expect(sum('orders')).toBe(t < 3 ? 84 : 82)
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

it(task.caseId, () => runBackendCase(study(task)), 1_800_000)
