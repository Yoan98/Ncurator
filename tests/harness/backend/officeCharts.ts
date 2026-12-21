import { posix } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import type JSZip from 'jszip'
import ExcelJS from 'exceljs'
import { xml } from './officeStudy'

// Follow package relationships. Detached charts or obsolete workbooks are not evidence.
const elements = (parent: Document | Element, name: string) =>
  Array.from(parent.getElementsByTagNameNS('*', name))
const root = async (zip: JSZip, part: string) =>
  new DOMParser().parseFromString(await xml(zip, part), 'text/xml').documentElement
const reference = (e: Element) =>
  e.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')

async function relations(zip: JSZip, part: string) {
  const folder = posix.dirname(part)
  const rels = await root(zip, posix.join(folder, '_rels', posix.basename(part) + '.rels'))
  const items = elements(rels, 'Relationship')
  return (type: string, id?: string) => {
    const rel = items.find(
      (item) =>
        item.getAttribute('Type')?.endsWith('/' + type) && (!id || item.getAttribute('Id') === id)
    )
    const target = rel?.getAttribute('Target')
    if (!target || rel?.getAttribute('TargetMode') === 'External')
      throw Error('Missing ' + type + ' for ' + part)
    return posix.resolve('/', folder, decodeURIComponent(target)).slice(1)
  }
}

async function children(zip: JSZip, part: string, name: string, type: string) {
  const doc = await root(zip, part)
  // Section extensions also contain sldId nodes, without presentation relationships.
  const items = elements(doc, name).filter(
    (item) => name !== 'sldId' || item.namespaceURI === doc.namespaceURI
  )
  if (!items.length) return []
  const resolve = await relations(zip, part)
  return items.map((item) => {
    const id = reference(item)
    if (!id) throw Error('Missing ' + name + ' id in ' + part)
    return resolve(type, id)
  })
}

export const slideParts = (zip: JSZip) => children(zip, 'ppt/presentation.xml', 'sldId', 'slide')
export const slideLayout = async (zip: JSZip, part: string) =>
  (await relations(zip, part))('slideLayout')

function seriesData(series: Element, name: string) {
  const data = elements(series, name)[0]
  return {
    ref: elements(data, 'f')[0]?.textContent?.replace(/[$']/gu, '').replace(/^=/u, '') ?? '',
    cache: elements(data, 'pt')
      .sort((a, b) => Number(a.getAttribute('idx')) - Number(b.getAttribute('idx')))
      .map((item) => elements(item, 'v')[0].textContent ?? '')
  }
}

export async function workbookBars(zip: JSZip) {
  const values: ReturnType<typeof seriesData>[] = []
  for (const sheet of await children(zip, 'xl/workbook.xml', 'sheet', 'worksheet')) {
    for (const drawing of await children(zip, sheet, 'drawing', 'drawing')) {
      for (const chart of await children(zip, drawing, 'chart', 'chart')) {
        for (const bar of elements(await root(zip, chart), 'barChart')) {
          for (const series of elements(bar, 'ser')) values.push(seriesData(series, 'val'))
        }
      }
    }
  }
  return values
}

function readRange(book: ExcelJS.Workbook, ref: string) {
  const match = /^(.+)!([A-Z]+\d+):([A-Z]+\d+)$/iu.exec(ref)
  if (!match) throw Error('Invalid chart reference ' + ref)
  const [, name, start, end] = match
  const sheet = book.getWorksheet(name)!
  const a = sheet.getCell(start),
    b = sheet.getCell(end)
  const values: ExcelJS.CellValue[] = []
  for (let row = Number(a.row); row <= Number(b.row); row++) {
    for (let col = Number(a.col); col <= Number(b.col); col++) {
      const cell = sheet.getCell(row, col)
      values.push(cell.formula ? cell.result : cell.value)
    }
  }
  return values
}

export async function slideSeries(zip: JSZip, part: string) {
  const result: {
    chart: string
    workbook: string
    kind: string
    data: {
      labels: string[]
      values: number[]
      embeddedLabels: ExcelJS.CellValue[]
      embeddedValues: ExcelJS.CellValue[]
    }
  }[] = []
  for (const chart of await children(zip, part, 'chart', 'chart')) {
    const doc = await root(zip, chart)
    const source = elements(doc, 'externalData')[0]
    const id = source && reference(source)
    if (!id) throw Error('Missing embedded data for ' + chart)
    const workbook = (await relations(zip, chart))('package', id)
    const book = new ExcelJS.Workbook()
    await book.xlsx.load((await zip.file(workbook)!.async('nodebuffer')) as never)
    for (const series of elements(doc, 'ser')) {
      const cat = seriesData(series, 'cat'),
        val = seriesData(series, 'val')
      result.push({
        chart,
        workbook,
        kind: (series.parentNode as Element).localName,
        data: {
          labels: cat.cache,
          values: val.cache.map(Number),
          embeddedLabels: readRange(book, cat.ref),
          embeddedValues: readRange(book, val.ref)
        }
      })
    }
  }
  return result
}
