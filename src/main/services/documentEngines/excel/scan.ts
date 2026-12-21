import { fromFile } from '@office-kit/xlsx/node'
import { loadWorkbookStream } from '@office-kit/xlsx/streaming'
import { isFormulaValue, cellValueAsPrimitive } from '@office-kit/xlsx/cell'
import { rangeBoundaries, isValidRangeRef } from '@office-kit/xlsx/utils'
import { z } from 'zod'
import { DocumentError } from '../runtime/file'
import type { CellValue, ScanOptions } from './index'

const row = z.number().int().min(1).max(1048576)
const config = z.strictObject({
  sheet: z.string().min(1),
  columns: z.string().regex(/^[A-Za-z]{1,3}:[A-Za-z]{1,3}$/),
  fromRow: row.optional(),
  toRow: row.optional()
})

export async function* scanRows(
  file: string,
  options: ScanOptions
): AsyncIterable<readonly CellValue[]> {
  const { data } = config.safeParse(options)
  if (!data || !isValidRangeRef(data.columns) || (data.toRow && data.toRow < (data.fromRow ?? 1)))
    throw new DocumentError('INVALID_RANGE')
  const { minCol, maxCol } = rangeBoundaries(data.columns)
  const stream = await loadWorkbookStream(fromFile(file))
  try {
    if (!stream.sheetNames.includes(data.sheet))
      throw new DocumentError('SHEET_NOT_FOUND', data.sheet)
    const sheet = stream.openWorksheet(data.sheet)
    for await (const cells of sheet.iterValues({
      minRow: data.fromRow,
      maxRow: data.toRow,
      minCol,
      maxCol
    })) {
      const row = cells.map((value) => {
        if (isFormulaValue(value)) throw new DocumentError('FORMULA_PENDING')
        return cellValueAsPrimitive(value)
      })
      yield Object.freeze(row)
    }
  } finally {
    await stream.close()
  }
}
