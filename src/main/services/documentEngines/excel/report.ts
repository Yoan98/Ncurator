import Engine from '@univerjs/engine-formula/lib/cjs/index.js'
import { isFormulaValue, makeFormula, type Cell } from '@office-kit/xlsx/cell'
import {
  rangeBoundaries,
  tupleToCoordinate,
  isValidCellRef,
  isValidColumnNumber
} from '@office-kit/xlsx/utils'
import type { Worksheet } from '@office-kit/xlsx/worksheet'
import { DocumentError } from '../runtime/file'
type Box = ReturnType<typeof rangeBoundaries>
const inside = (b: Box, row: number, col: number) =>
  row >= b.minRow && row <= b.maxRow && col >= b.minCol && col <= b.maxCol

// Stage the complete destination before replacing it, including overlapping copies.
export function transfer(sheet: Worksheet, src: Box, target: string, order?: Map<number, number>) {
  if (!isValidCellRef(target)) throw new DocumentError('INVALID_ADDRESS')
  const { minRow, minCol } = rangeBoundaries(target)
  const dr = minRow - src.minRow,
    dc = minCol - src.minCol
  const dst = { minRow, minCol, maxRow: src.maxRow + dr, maxCol: src.maxCol + dc }
  if (dst.maxRow > 1048576 || !isValidColumnNumber(dst.maxCol))
    throw new DocumentError('OUT_OF_BOUNDS')
  for (const range of sheet.mergedCells)
    for (const b of [src, dst]) {
      if (
        range.maxRow >= b.minRow &&
        range.minRow <= b.maxRow &&
        range.maxCol >= b.minCol &&
        range.minCol <= b.maxCol
      )
        throw new DocumentError('MERGED_RANGE')
    }
  const next = (r: number) => order?.get(r) ?? r + dr
  function relocate<T extends { ref: string }>(items: T[]) {
    const keep: T[] = [],
      added: T[] = []
    for (const item of items) {
      const b = rangeBoundaries(item.ref)
      if (!inside(dst, b.minRow, b.minCol)) keep.push(item)
      if (inside(src, b.minRow, b.minCol)) {
        if (!isValidCellRef(item.ref)) throw new DocumentError('UNSUPPORTED_RANGE')
        added.push({
          ...structuredClone(item),
          ref: tupleToCoordinate(b.minCol + dc, next(b.minRow))
        })
      }
    }
    return [...keep, ...added]
  }
  const links = relocate(sheet.hyperlinks),
    comments = relocate(sheet.legacyComments)
  const pending: Cell[] = [],
    clear: Cell[] = []
  const builder = new Engine.LexerTreeBuilder()
  try {
    for (const [r, row] of sheet.rows) {
      if ((r < src.minRow || r > src.maxRow) && (r < dst.minRow || r > dst.maxRow)) continue
      for (const [c, cell] of row) {
        const source = inside(src, r, c),
          dest = inside(dst, r, c)
        if (!source && !dest) continue
        if (isFormulaValue(cell.value) && cell.value.t !== 'normal')
          throw new DocumentError('UNSUPPORTED_FORMULA')
        if (dest) clear.push(cell)
        if (!source) continue
        const clone = structuredClone(cell)
        clone.row = next(r)
        clone.col = c + dc
        if (isFormulaValue(clone.value)) {
          const moved = builder.moveFormulaRefOffset('=' + clone.value.formula, dc, clone.row - r)
          clone.value = makeFormula(moved)
        }
        pending.push(clone)
      }
    }
  } finally {
    builder.dispose()
  }
  for (const cell of clear) sheet.rows.get(cell.row)!.delete(cell.col)
  for (const cell of pending) {
    let row = sheet.rows.get(cell.row)
    if (!row) sheet.rows.set(cell.row, (row = new Map()))
    row.set(cell.col, cell)
    sheet._appendRowCursor = Math.max(sheet._appendRowCursor, cell.row)
  }
  sheet.hyperlinks = links
  sheet.legacyComments = comments
}
