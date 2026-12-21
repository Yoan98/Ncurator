import { createCanvas } from '@napi-rs/canvas'
import { DOMParser } from '@xmldom/xmldom'
import { unzipSync } from 'fflate'
import { createPptTextMeasurer, renderPptSvg } from '../../../shared/pptTextMeasurer'

const MiB = 1024 * 1024
export const COVER_EDGE = 320

/** Walk the directory before invoking a native provider or a full presentation parser. */
export function checkOfficeArchive(bytes: Uint8Array): void {
  let entries = 0
  let total = 0
  unzipSync(bytes, {
    filter({ originalSize, size }) {
      total += originalSize
      if (
        ++entries > 2048 ||
        originalSize > 12 * MiB ||
        total > 40 * MiB ||
        size > bytes.length ||
        (originalSize > MiB && originalSize > size * 150)
      ) {
        throw new Error('Office preview exceeds budget')
      }
      return false
    }
  })
  if (!entries) throw new Error('Empty Office file')
}

function xml(bytes: Uint8Array, path: string): Document {
  const data = unzipSync(bytes, {
    filter: (entry) => entry.name === path && entry.originalSize <= 2 * MiB
  })[path]
  if (!data || data.byteLength > 2 * MiB) throw new Error('Missing or oversized XML part')
  const source = new TextDecoder().decode(data)
  if (/<!DOCTYPE|<!ENTITY/i.test(source)) throw new Error('Invalid Office XML')
  return new DOMParser({
    errorHandler: {
      error: () => {
        throw new Error('Malformed XML')
      }
    }
  }).parseFromString(source, 'application/xml')
}

const font = '"Microsoft YaHei", "PingFang SC", Arial, sans-serif'

/** A small content preview for machines without an Office thumbnail provider. */
function word(bytes: Uint8Array): Buffer | null {
  const doc = xml(bytes, 'word/document.xml')
  const canvas = createCanvas(228, COVER_EDGE)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#30343b'
  let y = 20
  const paragraphs = doc.getElementsByTagNameNS('*', 'p')
  for (let i = 0; i < paragraphs.length && y < canvas.height; ++i) {
    const p = paragraphs[i]
    const text = Array.from(p.getElementsByTagNameNS('*', 't'), (t) => t.textContent)
      .join('')
      .trim()
      .slice(0, 1500)
    if (!text) continue
    const heading = /title|heading/i.test(
      p.getElementsByTagNameNS('*', 'pStyle')[0]?.getAttribute('w:val') || ''
    )
    const size = heading ? 11 : 7
    ctx.font = (heading ? 'bold ' : '') + size + 'px ' + font
    let line = ''
    for (const ch of text) {
      if (ctx.measureText(line + ch).width > 192) {
        ctx.fillText(line, 18, (y += size + 4))
        line = ''
        if (y >= canvas.height) break
      }
      line += ch
    }
    if (line) ctx.fillText(line, 18, (y += size + 4))
    y += 4
  }
  return y === 20 ? null : canvas.toBuffer('image/png')
}

function spreadsheet(bytes: Uint8Array): Buffer | null {
  const workbook = xml(bytes, 'xl/workbook.xml')
  const sheet = Array.from(workbook.getElementsByTagNameNS('*', 'sheet')).find(
    (s) => !s.getAttribute('state') || s.getAttribute('state') === 'visible'
  )
  if (!sheet) return null
  const rels = xml(bytes, 'xl/_rels/workbook.xml.rels')
  const target = Array.from(rels.getElementsByTagNameNS('*', 'Relationship'))
    .find((r) => r.getAttribute('Id') === sheet.getAttribute('r:id'))
    ?.getAttribute('Target')
  if (!target || !/^(?:\/xl\/)?worksheets\/[\w.-]+\.xml$/.test(target)) return null
  const doc = xml(bytes, target.startsWith('/') ? target.slice(1) : 'xl/' + target)
  const canvas = createCanvas(COVER_EDGE, 224)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#fff'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.strokeStyle = '#e2e6e5'
  ctx.font = '9px ' + font
  for (let row = 0; row < 14; row++) {
    for (let col = 0; col < 5; col++) ctx.strokeRect(col * 64 + 0.5, row * 16 + 0.5, 64, 16)
  }
  ctx.fillStyle = '#333a3a'
  let strings: HTMLCollectionOf<Element> | undefined
  let painted = false
  const cells = doc.getElementsByTagNameNS('*', 'c')
  for (let i = 0; i < Math.min(2000, cells.length); i++) {
    const cell = cells[i]
    const pos = /^([A-E])([1-9]|1[0-4])$/.exec(cell.getAttribute('r') || '')
    if (!pos) continue
    const type = cell.getAttribute('t')
    let value = cell.getElementsByTagNameNS('*', type === 'inlineStr' ? 'is' : 'v')[0]?.textContent
    if (!value) continue
    if (type === 's') {
      strings ??= xml(bytes, 'xl/sharedStrings.xml').getElementsByTagNameNS('*', 'si')
      value = strings[Number(value)]?.textContent
    }
    if (!value) continue
    ctx.fillText(
      value.slice(0, 16),
      (pos[1].charCodeAt(0) - 65) * 64 + 4,
      (Number(pos[2]) - 1) * 16 + 12,
      56
    )
    painted = true
  }
  return painted ? canvas.toBuffer('image/png') : null
}

export async function renderOfficeCover(bytes: Uint8Array, ext: string): Promise<Buffer | null> {
  if (ext === '.docx') return word(bytes)
  if (ext.startsWith('.xl')) return spreadsheet(bytes)
  const { getSlides, getSlideSize, loadPresentation } = await import('@office-kit/pptx')
  const { Resvg } = await import('@resvg/resvg-js')
  const presentation = await loadPresentation(bytes)
  const slide = getSlides(presentation)[0]
  if (!slide) return null
  const size = getSlideSize(presentation)
  const measure = createPptTextMeasurer(createCanvas(1, 1).getContext('2d'))
  const svg = renderPptSvg(presentation, slide, measure)
  if (svg.length > 8 * MiB) return null
  const renderer = new Resvg(svg, {
    fitTo: { mode: size && size.height > size.width ? 'height' : 'width', value: COVER_EDGE },
    font: { defaultFontFamily: process.platform === 'darwin' ? 'PingFang SC' : 'Microsoft YaHei' }
  })
  return renderer.render().asPng()
}
