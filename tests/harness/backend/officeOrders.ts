import type JSZip from 'jszip'
import type ExcelJS from 'exceljs'
import { expect } from 'vitest'
import {
  type OfficeFiles,
  sheet,
  body,
  text,
  headerFooter,
  archive,
  root,
  relations,
  elements,
  reference
} from './officeFiles'

export async function checkOrders(f: OfficeFiles, t: number, a: OfficeFiles) {
  const name = '出库.xlsx',
    summary = '交付摘要.docx'
  const source = (await sheet(a, name)).getWorksheet('出库记录')!
  const out = await sheet(f, name)
  const separate = out.getWorksheet('交付汇总')
  expect(out.worksheets.map((s) => s.name).sort()).toEqual(
    ['出库记录', ...(separate ? ['交付汇总'] : []), ...(t >= 4 ? ['站点透视'] : [])].sort()
  )
  const records = out.getWorksheet('出库记录')!,
    totals = separate ?? records
  const groups = ['华南', '华东', '西北', '东北'].map((station) => ({
    station,
    orders: 0,
    units: 0,
    amount: 0
  }))
  const cancelled = t === 5 ? ['D026'] : ['D008', 'D026']
  source.eachRow((row, index) => {
    if (index === 1) return
    if (t >= 3 && cancelled.includes(row.getCell(1).text)) row.getCell(5).value = '取消'
    if (row.getCell(5).text !== '完成') return
    const group = groups.find((g) => g.station === row.getCell(2).text)!
    const count = Number(row.getCell(3).value)
    group.orders++
    group.units += count
    group.amount += count * Number(row.getCell(4).value)
  })
  const actualRows = records.getSheetValues()
  const detailRows = separate
    ? actualRows
    : actualRows.slice(0, source.rowCount + 1).map((row) => row?.slice(0, source.columnCount + 1))
  expect(detailRows, '原始明细与预期不符').toEqual(source.getSheetValues())
  const sum = (key: 'orders' | 'units' | 'amount') => groups.reduce((s, g) => s + g[key], 0)

  let columns = new Map<string, number>()
  const found: string[] = []
  totals.eachRow((row, index) => {
    // Only cells outside the original detail rectangle can belong to the summary.
    const detailColumns = !separate && index <= source.rowCount ? source.columnCount : 0
    if (!detailColumns) expect(row.getCell(1).text.trim()).not.toMatch(/^D\d+$/u)
    if (row.cellCount <= detailColumns) return
    if (!columns.size) {
      const header = new Map<string, number>()
      row.eachCell((cell, col) => {
        if (col <= detailColumns) return
        const label = cell.text
        if (/站点|站名|区域/u.test(label)) header.set('station', col)
        if (/订单|单数|笔数/u.test(label)) header.set('orders', col)
        else if (/设备|台数|数量/u.test(label)) header.set('units', col)
        if (/应收|金额|总价|货款/u.test(label)) header.set('amount', col)
      })
      if (header.size === 4 && new Set(header.values()).size === 4) columns = header
      return
    }
    const label = row.getCell(columns.get('station')!).text.trim()
    const station = groups.find((group) => label === group.station)
    if (station) found.push(station.station)
    else if (!/^(?:总计|合计|全部|小计|总和|Grand Total)$/iu.test(label)) {
      for (const key of ['orders', 'units', 'amount'] as const) {
        const cell = row.getCell(columns.get(key)!)
        expect(cell.formula ? cell.result : cell.value).not.toBeTypeOf('number')
      }
      return
    }
    for (const key of ['orders', 'units', 'amount'] as const) {
      const cell = row.getCell(columns.get(key)!)
      expect(cell.formula ? cell.result : cell.value).toBe(station ? station[key] : sum(key))
    }
  })
  expect(found.sort()).toEqual(groups.map((g) => g.station).sort())
  if (t >= 4) await checkPivot(await archive(f, name), source, out.getWorksheet('站点透视')!)
  expect(records.views ?? [], '出库记录须保留冻结首行').toContainEqual(
    expect.objectContaining({ state: 'frozen', ySplit: 1 })
  )
  if (t === 1) return
  expect(sum('orders')).toBe(t < 3 ? 84 : 84 - cancelled.length)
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

// Resolve the pivot from its sheet, then verify displayed subtotals independently of the cache.
async function checkPivot(zip: JSZip, source: ExcelJS.Worksheet, pivot: ExcelJS.Worksheet) {
  const book = 'xl/workbook.xml'
  const sheet = elements(await root(zip, book), 'sheet').find(
    (e) => e.getAttribute('name') === pivot.name
  )!
  const id = reference(sheet)
  if (!id) throw Error('Missing pivot sheet relationship')
  const part = (await relations(zip, book))('worksheet', id)
  const page = await root(zip, part)
  const setup = elements(page, 'pageSetup')[0]
  expect(setup.getAttribute('orientation')).toBe('landscape')
  expect(setup.getAttribute('fitToWidth') ?? '1').toBe('1')
  expect(elements(page, 'pageSetUpPr')[0]?.getAttribute('fitToPage')).toMatch(/^(1|true)$/u)
  const definition = (await relations(zip, part))('pivotTable')
  const table = await root(zip, definition)
  const cache = (await relations(zip, definition))('pivotCacheDefinition')
  const origin = elements(await root(zip, cache), 'worksheetSource')[0]
  expect(origin.getAttribute('sheet')).toBe(source.name)
  expect(origin.getAttribute('ref')?.replaceAll('$', '')).toBe('A1:E' + source.rowCount)
  const axis = (name: string) =>
    elements(table, name)
      .flatMap((e) => elements(e, 'field'))
      .map((e) => Number(e.getAttribute('x')))
      .filter((i) => i >= 0)
  const rows = axis('rowFields'),
    cols = axis('colFields')
  expect([...rows, ...cols].sort()).toEqual([1, 4])
  const fields = elements(table, 'dataField')
  expect(fields).toHaveLength(1)
  expect(fields[0].getAttribute('fld')).toBe('2')
  expect(fields[0].getAttribute('subtotal') || 'sum').toBe('sum')
  const totals = new Map<string, number>()
  source.eachRow((row, n) => {
    if (n === 1) return
    const key = [...rows, ...cols].map((i) => row.getCell(i + 1).text).join('/')
    totals.set(key, (totals.get(key) ?? 0) + Number(row.getCell(3).value))
  })
  const range = elements(table, 'location')[0]
    .getAttribute('ref')!
    .split(':')
    .map((address) => pivot.getCell(address))
  const [start, end] = range
  const matrix = Array.from({ length: Number(end.row) - Number(start.row) + 1 }, (_, r) =>
    Array.from({ length: Number(end.col) - Number(start.col) + 1 }, (_, c) =>
      pivot.getCell(Number(start.row) + r, Number(start.col) + c).text.trim()
    )
  )
  // With both fields on one axis Excel may indent the child label in the parent's column.
  if (!rows.length) {
    const transposed = matrix[0].map((_, col) => matrix.map((row) => row[col]))
    matrix.splice(0, matrix.length, ...transposed)
  }
  let parent = ''
  for (const row of matrix) {
    if ([...totals.keys()].some((key) => key.startsWith(row[0] + '/'))) parent = row[0]
    for (let c = 1; c < row.length; c++) {
      if (!row[c]) continue
      const labels =
        rows.length === 1
          ? matrix.map((header) => row[0] + '/' + header[c])
          : [parent + '/' + row[c - 1]]
      const key = labels.find((label) => totals.has(label))
      if (!key) continue
      expect(Number(row[c]), key).toBe(totals.get(key))
      totals.delete(key)
    }
  }
  expect([...totals.keys()]).toEqual([])
}
