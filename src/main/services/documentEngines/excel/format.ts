import type { Workbook } from '@office-kit/xlsx/workbook'
import type { Cell } from '@office-kit/xlsx/cell'
import {
  alignCellHorizontal,
  patchCellFont,
  setCellBackgroundColor,
  setCellBorderAll,
  setCellNumberFormat,
  rgbColor,
  wrapCellText
} from '@office-kit/xlsx/styles'
import { z } from 'zod'
import { invalidOptions, rgb } from '../runtime/options'
import type { CellStyle } from './index'

const hex = rgb.transform((s) => 'FF' + s.slice(1).toUpperCase())
const schema = z.strictObject({
  alignment: z.enum(['left', 'center', 'right']).optional(),
  fontFamily: z.string().min(1).optional(),
  fontSize: z.number().positive().optional(),
  color: hex.optional(),
  fill: hex.optional(),
  bold: z.boolean().optional(),
  italic: z.boolean().optional(),
  border: z
    .strictObject({
      color: hex,
      style: z.enum(['thin', 'medium', 'thick', 'dashed', 'dotted', 'double'])
    })
    .optional(),
  numberFormat: z.string().min(1).optional(),
  wrapText: z.boolean().optional()
})

// A partial format must preserve the existing font, alignment and unrelated
// number-format properties. Validate once, before the first cell changes.
export function formatter(book: Workbook, style: CellStyle) {
  const { data, error } = schema.safeParse(style)
  if (!data || !Object.values(data).some((v) => v !== undefined))
    throw invalidOptions('INVALID_STYLE', 'CellStyle', error)
  const font = {
    ...(data.fontFamily ? { name: data.fontFamily } : {}),
    ...(data.fontSize ? { size: data.fontSize } : {}),
    ...(data.color ? { color: rgbColor(data.color) } : {}),
    ...(data.bold !== undefined ? { bold: data.bold } : {}),
    ...(data.italic !== undefined ? { italic: data.italic } : {})
  }
  const haveFont = Object.keys(font).length > 0
  return (cell: Cell) => {
    if (haveFont) patchCellFont(book, cell, font)
    if (data.alignment) alignCellHorizontal(book, cell, data.alignment)
    if (data.fill) setCellBackgroundColor(book, cell, data.fill)
    if (data.border) setCellBorderAll(book, cell, data.border)
    if (data.numberFormat) setCellNumberFormat(book, cell, data.numberFormat)
    if (data.wrapText !== undefined) wrapCellText(book, cell, data.wrapText)
  }
}
