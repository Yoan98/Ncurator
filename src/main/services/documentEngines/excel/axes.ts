import { z } from 'zod'
import type { Workbook } from '@office-kit/xlsx/workbook'
import type { Worksheet } from '@office-kit/xlsx/worksheet'
import { DocumentError } from '../runtime/file'

const limits = { row: 1048576, column: 16384 }
export const axisEdit = z
  .strictObject({
    sheet: z.number().int().positive(),
    axis: z.enum(['row', 'column']),
    at: z.number().int().positive(),
    count: z.number().int()
  })
  .refine(({ axis, at, count }) => count !== 0 && at + Math.abs(count) - 1 <= limits[axis])
export type AxisEdit = z.infer<typeof axisEdit>
export function sheetId(book: Workbook, sheet: Worksheet) {
  const entry = book.sheets.find((s) => s.sheet === sheet)
  if (!entry) throw new DocumentError('DELETED_OBJECT')
  return entry.sheetId
}

// The lower and upper edges follow different rules when a deletion intersects
// a range. An empty interval stays deleted even after further insertions.
export function shift(lo: number, hi: number, { axis, at, count }: AxisEdit) {
  if (hi < at) return [lo, hi] as const
  const next = lo < at ? lo : Math.max(at, lo + count)
  const end = Math.max(at - 1, hi + count)
  if (end > limits[axis]) throw new DocumentError('OUT_OF_BOUNDS')
  if (end < next) return undefined
  return [next, end] as const
}
type Box = { minRow: number; maxRow: number; minCol: number; maxCol: number }
export function track<T extends Box>(box: T, sheet: number, edits: readonly AxisEdit[]) {
  let index = edits.length
  let deleted = false
  return () => {
    while (index < edits.length && !deleted) {
      const edit = edits[index++]
      if (edit.sheet !== sheet) continue
      const [lo, hi] =
        edit.axis === 'row' ? (['minRow', 'maxRow'] as const) : (['minCol', 'maxCol'] as const)
      const shifted = shift(box[lo], box[hi], edit)
      if (!shifted) {
        deleted = true
        break
      }
      box[lo] = shifted[0]
      box[hi] = shifted[1]
    }
    if (deleted) throw new DocumentError('DELETED_OBJECT')
    return box
  }
}
