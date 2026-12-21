import { posix } from 'node:path'
import { DOMParser } from '@xmldom/xmldom'
import type JSZip from 'jszip'
import ExcelJS from 'exceljs'
import { expect } from 'vitest'
import { xml, text } from './officeFiles'

// Follow package relationships. Detached charts or obsolete workbooks are not evidence.
const elements = (parent: Document | Element, name: string) =>
  Array.from(parent.getElementsByTagNameNS('*', name))
const root = async (zip: JSZip, part: string) =>
  new DOMParser().parseFromString(await xml(zip, part), 'text/xml').documentElement
const reference = (e: Element) =>
  e.getAttributeNS(
    'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
    'embed'
  ) || e.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id')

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
  type Range = ReturnType<typeof seriesData>
  const values: (Range & { categories: Range })[] = []
  for (const sheet of await children(zip, 'xl/workbook.xml', 'sheet', 'worksheet')) {
    for (const drawing of await children(zip, sheet, 'drawing', 'drawing')) {
      for (const chart of await children(zip, drawing, 'chart', 'chart')) {
        for (const bar of elements(await root(zip, chart), 'barChart')) {
          for (const series of elements(bar, 'ser'))
            values.push({ ...seriesData(series, 'val'), categories: seriesData(series, 'cat') })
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

async function slideSeries(zip: JSZip, part: string) {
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

export async function speakerNotes(zip: JSZip, part: string) {
  return text(await xml(zip, (await relations(zip, part))('notesSlide')))
}

export async function chartValues(zip: JSZip, part: string, bars = false) {
  const series = await slideSeries(zip, part)
  expect(series.length).toBeGreaterThan(0)
  return series.flatMap(({ kind, data }) => {
    if (bars) expect(kind).toBe('barChart')
    expect(data.values).toEqual(data.embeddedValues.map(Number))
    expect(data.labels).toEqual(data.embeddedLabels.map(String))
    return data.values
  })
}

export async function checkOriginalPages(source: JSZip, out: JSZip) {
  const before = await slideParts(source)
  const after = await slideParts(out)
  for (const [i, part] of before.entries()) {
    expect(text(await xml(out, after[i]))).toBe(text(await xml(source, part)))
    const images = await children(source, part, 'blip', 'image')
    const copies = await children(out, after[i], 'blip', 'image')
    expect(copies).toHaveLength(images.length)
    for (const [j, image] of images.entries()) {
      const bytes = await source.file(image)!.async('nodebuffer')
      expect(bytes.equals(await out.file(copies[j])!.async('nodebuffer'))).toBe(true)
    }
  }
}

// Use shape coordinates, including group transforms. This tests bounds, not visual quality.
function onCanvas(shape: Element, width: number, height: number) {
  let x = 0,
    y = 0,
    w = 0,
    h = 0
  for (let node: Element | null = shape; node; node = node.parentNode as Element | null) {
    if (node !== shape && node.localName !== 'grpSp') continue
    if (['1', 'true'].includes(elements(node, 'cNvPr')[0]?.getAttribute('hidden') ?? ''))
      return false
    const transform = elements(node, 'xfrm')[0]
    if (!transform) continue
    const value = (tag: string, attr: string) =>
      Number(elements(transform, tag)[0]?.getAttribute(attr))
    const ox = value('off', 'x'),
      oy = value('off', 'y'),
      cx = value('ext', 'cx'),
      cy = value('ext', 'cy')
    if (node === shape) {
      x = ox
      y = oy
      w = cx
      h = cy
      continue
    }
    const sx = cx / value('chExt', 'cx') || 1,
      sy = cy / value('chExt', 'cy') || 1
    x = ox + (x - value('chOff', 'x')) * sx
    y = oy + (y - value('chOff', 'y')) * sy
    w *= sx
    h *= sy
  }
  return w > 0 && h > 0 && x < width && y < height && x + w > 0 && y + h > 0
}

export async function slideTextOnCanvas(zip: JSZip, part: string, only?: 'tbl') {
  const size = elements(await root(zip, 'ppt/presentation.xml'), 'sldSz')[0]
  const page = await root(zip, part)
  if (['0', 'false'].includes(page.getAttribute('show') ?? '')) return ''
  const shapes = only
    ? elements(page, 'graphicFrame').filter((e) => elements(e, only).length)
    : [...elements(page, 'sp'), ...elements(page, 'graphicFrame')]
  return shapes
    .filter((shape) =>
      onCanvas(shape, Number(size.getAttribute('cx')), Number(size.getAttribute('cy')))
    )
    .flatMap((shape) => elements(shape, 't').map((e) => e.textContent))
    .join('')
    .replace(/[\s,，]/gu, '')
    .replaceAll('％', '%')
}
