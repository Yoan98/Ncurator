import { writeFile } from 'node:fs/promises'
import type { Workbook } from '@office-kit/xlsx/workbook'
import { isFormulaValue } from '@office-kit/xlsx/cell'
import { getCell, getMergedRangeAt, type Worksheet } from '@office-kit/xlsx/worksheet'
import {
  getCellAlignment,
  getCellDisplayText,
  getCellFill,
  getCellFont,
  colorToHex
} from '@office-kit/xlsx/styles'
import { boundariesToRangeString, type rangeBoundaries } from '@office-kit/xlsx/utils'
import { DocumentError, previewPath } from '../runtime/file'

type Box = ReturnType<typeof rangeBoundaries>
const color = (hex: string | undefined, fallback: string) =>
  hex && /[0-9a-f]{6}$/i.test(hex) ? '#' + hex.slice(-6) : fallback

// A finite viewport for deeply sparse or formatted-to-the-edge worksheets.
// Report the actual rectangle: no implicit claim that the whole sheet is visible.
function offsets(first: number, last: number, limit: number, size: (index: number) => number) {
  const starts = [0]
  for (let i = first; i <= last && i < first + limit; i++) {
    const end = starts[starts.length - 1] + Math.round(size(i))
    if (end > 3600 || !Number.isFinite(end)) break
    starts.push(end)
  }
  if (!starts.at(-1)) throw new DocumentError('UNSUPPORTED_VIEWPORT')
  return starts
}

export async function renderCells(book: Workbook, sheet: Worksheet, box: Box) {
  const { createCanvas } = await import('@napi-rs/canvas')
  const { minCol, minRow } = box
  const columns = Array.from(sheet.columnDimensions.values())
  const x = offsets(minCol, box.maxCol, 32, (c) => {
    const dim = sheet.columnDimensions.get(c) ?? columns.find((d) => d.min <= c && c <= d.max)
    return dim?.hidden ? 0 : (dim?.width ?? sheet.defaultColumnWidth ?? 8.43) * 7 + 5
  })
  const y = offsets(minRow, box.maxRow, 120, (r) => {
    const dim = sheet.rowDimensions.get(r)
    return dim?.hidden ? 0 : ((dim?.height ?? sheet.defaultRowHeight ?? 15) * 4) / 3
  })
  const width = x.at(-1)! + 1,
    height = y.at(-1)! + 1
  const canvas = createCanvas(width, height)
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, height)
  let unresolved = 0
  for (let row = 0; row < y.length - 1; row++) {
    for (let col = 0; col < x.length - 1; col++) {
      const r = row + minRow,
        c = col + minCol
      const merged = getMergedRangeAt(sheet, r, c)
      if (
        merged &&
        (Math.max(minRow, merged.minRow) !== r || Math.max(minCol, merged.minCol) !== c)
      )
        continue
      const w = (x[(merged?.maxCol ?? c) - minCol + 1] ?? width - 1) - x[col]
      const h = (y[(merged?.maxRow ?? r) - minRow + 1] ?? height - 1) - y[row]
      if (!w || !h) continue
      const cell = getCell(sheet, merged?.minRow ?? r, merged?.minCol ?? c)
      const fill = cell && getCellFill(book, cell)
      ctx.fillStyle =
        fill?.kind === 'pattern' && fill.patternType === 'solid'
          ? color(colorToHex(fill.fgColor), '#ffffff')
          : '#ffffff'
      ctx.fillRect(x[col], y[row], w, h)
      ctx.strokeStyle = '#dadde2'
      ctx.strokeRect(x[col] + 0.5, y[row] + 0.5, w, h)
      if (!cell || cell.value === null) continue
      const value = cell.value
      const missing = isFormulaValue(value) && value.cachedValue === undefined
      if (missing) unresolved++
      const text = missing ? '=' + value.formula : getCellDisplayText(book, cell)
      const font = getCellFont(book, cell),
        align = getCellAlignment(book, cell)
      const size = ((font.size ?? 11) * 4) / 3
      ctx.save()
      ctx.beginPath()
      ctx.rect(x[col] + 1, y[row] + 1, w - 1, h - 1)
      ctx.clip()
      ctx.fillStyle = color(colorToHex(font.color), '#101010')
      ctx.font =
        (font.italic ? 'italic ' : '') +
        (font.bold ? 'bold ' : '') +
        size +
        'px "' +
        (font.name ?? 'Arial').replaceAll('"', '') +
        '","PingFang SC","PingFang HK","Microsoft YaHei","Noto Sans CJK SC","Songti SC",sans-serif'
      const numeric = typeof (isFormulaValue(value) ? value.cachedValue : value) === 'number'
      const right =
        align.horizontal === 'right' ||
        (numeric && (!align.horizontal || align.horizontal === 'general'))
      const center = align.horizontal === 'center'
      ctx.textAlign = center ? 'center' : right ? 'right' : 'left'
      ctx.textBaseline = 'middle'
      const lines: string[] = []
      for (const line of text.split(/\r?\n/)) {
        if (!align.wrapText) {
          lines.push(line)
          continue
        }
        let current = ''
        for (const char of line) {
          if (current && ctx.measureText(current + char).width > w - 6) {
            lines.push(current)
            current = ''
          }
          current += char
        }
        lines.push(current)
      }
      const first =
        align.vertical === 'top'
          ? size * 0.65
          : align.vertical === 'center'
            ? h / 2 - (lines.length - 1) * size * 0.6
            : h - (lines.length - 0.5) * size * 1.2
      lines.forEach((line, i) =>
        ctx.fillText(
          line,
          x[col] + (center ? w / 2 : right ? w - 3 : 3),
          y[row] + first + i * size * 1.2
        )
      )
      ctx.restore()
    }
  }
  const path = await previewPath()
  await writeFile(path, canvas.toBuffer('image/png'), { flag: 'wx' })
  const address = boundariesToRangeString({
    ...box,
    maxCol: minCol + x.length - 2,
    maxRow: minRow + y.length - 2
  })
  return {
    path,
    width,
    height,
    sheet: sheet.title,
    address,
    approximate: true,
    renderer: 'cells',
    unresolved,
    clipped: address !== boundariesToRangeString(box)
  }
}
