import { expect } from 'vitest'
import { archive, sheet, type OfficeFiles } from './officeFiles'
import { workbookBars } from './officeCharts'

export async function checkRetail(files: OfficeFiles, turn: number) {
  // Independently aggregated from the country and quantity columns of the pinned fixture.
  const totals =
    turn === 1
      ? { France: 112104, Germany: 119263, Portugal: 16258 }
      : { France: 110480, Germany: 117448, Portugal: 16180 }
  const total = Object.values(totals).reduce((sum, n) => sum + n)
  const name = '销量.xlsx'
  const table = (await sheet(files, name)).worksheets[0]
  const rows: { row: number; country: string; quantity: number }[] = []
  table.eachRow((row, i) => {
    const country = row.getCell(1).text.trim()
    const amount = row.getCell(2)
    if (i === 1 && !Object.hasOwn(totals, country) && typeof amount.value === 'string') return
    const quantity = amount.formula ? amount.result : amount.value
    expect(quantity).toBe(totals[country as keyof typeof totals])
    if (turn === 3) {
      const ratio = row.getCell(3)
      expect(ratio.formula).toBeTruthy()
      expect(ratio.result).toBeCloseTo(Number(quantity) / total, 4)
    }
    rows.push({ row: i, country, quantity: Number(quantity) })
  })
  expect(rows.map((r) => r.country).sort()).toEqual(Object.keys(totals).sort())
  if (turn !== 3) return
  const range = (col: string) => table.name + '!' + col + rows[0].row + ':' + col + rows[2].row
  const series = await workbookBars(await archive(files, name))
  const linked = series.find(
    (item) => item.ref === range('B') && item.categories.ref === range('A')
  )
  expect(linked).toBeDefined()
  if (linked!.cache.length) expect(linked!.cache.map(Number)).toEqual(rows.map((r) => r.quantity))
  if (linked!.categories.cache.length)
    expect(linked!.categories.cache).toEqual(rows.map((r) => r.country))
}
