import type { Workbook } from '@office-kit/xlsx/workbook'
import { rangeBoundaries } from '@office-kit/xlsx/utils'

// Some WPS exports contain intersecting merges. Keep the first range for display
// only. Edits are applied to the original file, never the normalized preview.
export function acceptPreviewMerge() {
  const accepted: ReturnType<typeof rangeBoundaries>[] = []
  return (ref: string) => {
    const box = rangeBoundaries(ref)
    if (
      accepted.some(
        (other) =>
          box.minRow <= other.maxRow &&
          box.maxRow >= other.minRow &&
          box.minCol <= other.maxCol &&
          box.maxCol >= other.minCol
      )
    )
      return false
    accepted.push(box)
    return true
  }
}

export function isProtectedWorkbook(book: Workbook) {
  return Boolean(
    book.vbaProject ||
    book.workbookProtection?.lockStructure ||
    book.sheets.some((entry) => entry.kind === 'worksheet' && entry.sheet.sheetProtection?.sheet)
  )
}
