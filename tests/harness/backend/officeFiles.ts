import { createHash } from 'node:crypto'
import { expect } from 'vitest'
import JSZip from 'jszip'
import ExcelJS from 'exceljs'

export type OfficeFiles = Map<string, Buffer>
export const sheet = async (files: OfficeFiles, name: string, ignoreMerges = false) => {
  const book = new ExcelJS.Workbook()
  await book.xlsx.load(
    files.get(name)! as never,
    ignoreMerges ? { ignoreNodes: ['mergeCells'] } : undefined
  )
  return book
}
export const archive = (files: OfficeFiles, name: string) => JSZip.loadAsync(files.get(name)!)
export const xml = async (zip: JSZip, part: string) => {
  const entry = zip.file(part)
  if (!entry) throw Error('Missing part ' + part)
  return entry.async('text')
}
// Only read text runs and chart values. Indentation and tracked deletions are not visible text.
export const text = (src: string) =>
  [...src.matchAll(/<(w:t|a:t|c:v)(?:\s[^>]*?)?>([\s\S]*?)<\/\1>/gu)]
    .map((m) => m[2])
    .join('')
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&apos;', "'")
    .replaceAll('&quot;', '"')
    .replaceAll('&amp;', '&')
export const body = async (files: OfficeFiles, name: string) =>
  xml(await archive(files, name), 'word/document.xml')
export const headerFooter = async (files: OfficeFiles, name: string) => {
  const zip = await archive(files, name)
  const parts = zip.file(/^word\/(?:header|footer)\d*\.xml$/u)
  return (await Promise.all(parts.map(async (part) => text(await part.async('text'))))).sort()
}
export const checkQuote = async (f: OfficeFiles, price: number, a: OfficeFiles) => {
  const n = 'quote.xlsx',
    before = await sheet(a, n, true),
    after = await sheet(f, n, true)
  expect(after.worksheets.map((s) => [s.name, s.state])).toEqual(
    before.worksheets.map((s) => [s.name, s.state])
  )
  const k = after.getWorksheet('厨房设备报价清单')!
  expect(k.getCell('G3').value).toBe(price)
  expect(k.getCell('H3').result).toBe(2 * price)
  // ExcelJS represents both <u/> and <u val="single"/>. Compare their effective style.
  function entries(ws: ExcelJS.Worksheet) {
    const cells = new Map<string, ExcelJS.CellValue>()
    ws.eachRow((row) =>
      row.eachCell((c) => {
        if (ws.name === k.name && c.address === 'G3') return
        const value = c.value
        if (c.formula) cells.set(c.address, { formula: c.formula })
        else if (value && typeof value === 'object' && 'richText' in value) {
          cells.set(c.address, {
            richText: value.richText.map((run) =>
              run.font?.underline === true
                ? { ...run, font: { ...run.font, underline: 'single' as const } }
                : run
            )
          })
        } else cells.set(c.address, value)
      })
    )
    return cells
  }
  for (const s of before.worksheets)
    expect(entries(after.getWorksheet(s.name)!)).toEqual(entries(s))
  const src = await archive(a, n),
    out = await archive(f, n)
  for (const key of ['xl/cellimages.xml', 'xl/_rels/cellimages.xml.rels'])
    expect(await xml(out, key)).toBe(await xml(src, key))
  expect(await xml(out, 'xl/_rels/workbook.xml.rels')).toContain('/cellImage')
  expect(await xml(out, '[Content_Types].xml')).toContain('/xl/cellimages.xml')
  const media = async (z: typeof src) =>
    new Set(
      await Promise.all(
        z.file(/^xl\/media\/.+/u).map(async (part) =>
          createHash('sha256')
            .update(await part.async('nodebuffer'))
            .digest('hex')
        )
      )
    )
  expect(await media(out)).toEqual(await media(src))
  for (const r of (await xml(src, 'xl/_rels/cellimages.xml.rels')).matchAll(/Target="([^"]+)"/gu)) {
    const key = 'xl/' + r[1]
    expect(
      (await src.file(key)!.async('nodebuffer')).equals(await out.file(key)!.async('nodebuffer'))
    ).toBe(true)
  }
  for (let i = 1; i <= before.worksheets.length; i++) {
    const ranges = async (z: typeof src) =>
      [
        ...(await xml(z, 'xl/worksheets/sheet' + i + '.xml')).matchAll(
          /<mergeCell\b[^>]*\bref="([^"]+)"/gu
        )
      ]
        .map((m) => m[1])
        .sort()
    expect(await ranges(out)).toEqual(await ranges(src))
  }
}
