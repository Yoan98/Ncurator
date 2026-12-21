import { createHash } from 'node:crypto'
import JSZip from 'jszip'
import { cellValueAsPrimitive, isFormulaValue, type CellValue } from '@office-kit/xlsx/cell'
import { fromArrayBuffer, loadWorkbook } from '@office-kit/xlsx/io'
import type { Workbook } from '@office-kit/xlsx/workbook'
import { tupleToCoordinate } from '@office-kit/xlsx/utils'

function fail(item: string): never {
  throw new Error(`Excel save verification failed (${item}). The original file was not changed.`)
}

// Media paths may change (.jpg -> .jpeg), but the binary data must survive.
async function preserveParts(original: JSZip, written: JSZip) {
  for (const pattern of [
    /^xl\/charts\/[^/]+\.xml$/i,
    /^xl\/drawings\/[^/]+\.xml$/i,
    /^xl\/pivotTables\/[^/]+\.xml$/i,
    /^xl\/pivotCache\/pivotCacheDefinition\d+\.xml$/i,
    /^xl\/externalLinks\/[^/]+\.xml$/i,
    /^xl\/tables\/[^/]+\.xml$/i,
    /^xl\/cellimages\.xml$/i
  ]) {
    const parts = original.file(pattern)
    if (parts.length > written.file(pattern).length) fail(parts[0].name)
  }
  const binary = /^xl\/(?:media|embeddings)\/[^/]+$/i
  const digest = async (entry: JSZip.JSZipObject) =>
    createHash('sha256')
      .update(await entry.async('uint8array'))
      .digest('hex')
  const found = new Set<string>()
  for (const entry of written.file(binary)) found.add(await digest(entry))
  for (const entry of original.file(binary)) if (!found.has(await digest(entry))) fail(entry.name)
}

function content(value: CellValue) {
  if (isFormulaValue(value)) return JSON.stringify([value.t, value.formula, value.si, value.ref])
  const v = cellValueAsPrimitive(value)
  return v instanceof Date ? v.getTime() : v
}

// Compare the serialized workbook to the intended native state, including sheets not shown in the grid.
export async function verifyExcelSave(original: JSZip, expected: Workbook, output: Uint8Array) {
  const written = await JSZip.loadAsync(output)
  await preserveParts(original, written)
  const actual = await loadWorkbook(fromArrayBuffer(output))
  if (actual.sheets.length !== expected.sheets.length) fail('worksheets')
  for (const [index, entry] of expected.sheets.entries()) {
    const other = actual.sheets[index]
    if (
      entry.kind !== other.kind ||
      entry.sheet.title !== other.sheet.title ||
      entry.state !== other.state
    )
      fail('worksheet order')
    if (entry.kind !== 'worksheet' || other.kind !== 'worksheet') continue
    const sheet = entry.sheet,
      read = other.sheet
    for (const k of [
      'mergedCells',
      'hyperlinks',
      'legacyComments',
      'threadedComments',
      'tables',
      'pivotTables',
      'dataValidations',
      'conditionalFormatting'
    ] as const) {
      if ((sheet[k]?.length ?? 0) !== (read[k]?.length ?? 0)) fail(sheet.title + ' ' + k)
    }
    for (const row of sheet.rows.values())
      for (const cell of row.values()) {
        const next = read.rows.get(cell.row)?.get(cell.col)
        if (content(cell.value) !== content(next?.value ?? null))
          fail(sheet.title + '!' + tupleToCoordinate(cell.col, cell.row))
      }
  }
}
