import Engine from '@univerjs/engine-formula/lib/cjs/index.js'
import { isFormulaValue } from '@office-kit/xlsx/cell'
import { renameSheet, type Workbook } from '@office-kit/xlsx/workbook'
import { getFreezePanes, setFreezePanes, type Worksheet } from '@office-kit/xlsx/worksheet'
import {
  columnIndexFromLetter,
  columnLetterFromIndex,
  boundariesToRangeString,
  rangeBoundaries
} from '@office-kit/xlsx/utils'
import { DocumentError } from '../runtime/file'
import { shift, type AxisEdit } from './axes'

export const quoted = (title: string) => "'" + title.replaceAll("'", "''") + "'!"
const unsupported = (): never => {
  throw new DocumentError('UNSUPPORTED_STRUCTURE_EDIT')
}

function columns(address: string, edit: AxisEdit) {
  if (/^\$?\d+:\$?\d+$/.test(address)) return address
  const parts = address
    .split(':')
    .map((a) => /^(\$?)([A-Z]{1,3})(\$?\d+)?$/i.exec(a) ?? unsupported())
  if (parts.length > 2) return unsupported()
  const a = columnIndexFromLetter(parts[0][2].toUpperCase()),
    b = parts[1] ? columnIndexFromLetter(parts[1][2].toUpperCase()) : a
  const span = shift(Math.min(a, b), Math.max(a, b), edit)
  if (!span) return '#REF!'
  return parts
    .map((m, i) => m[1] + columnLetterFromIndex(span[a > b ? 1 - i : i]) + (m[3] ?? ''))
    .join(':')
}

type Change = { title: string } | { edit: AxisEdit } | { remove: true }
function rewrite(
  builder: InstanceType<typeof Engine.LexerTreeBuilder>,
  text: string,
  local: string,
  source: string,
  change: Change
) {
  if (!text) return text
  const nodes = builder.sequenceNodesBuilder('=' + text)
  if (!nodes) return unsupported()
  let result = text
  for (const node of [...nodes].reverse()) {
    if (typeof node === 'string' || node.nodeType !== Engine.sequenceNodeType.REFERENCE) continue
    const token = node.token
    const mark = token.lastIndexOf('!')
    const prefix = token.slice(0, mark + 1)
    const name = mark < 0 ? local : token.slice(0, mark).replace(/^'|'$/g, '').replaceAll("''", "'")
    if (name.includes(':') || name.includes('[')) return unsupported()
    if (name.toLowerCase() !== source.toLowerCase()) continue
    if ('remove' in change) throw new DocumentError('SHEET_IN_USE')
    const address = token.slice(mark + 1)
    const next =
      'title' in change
        ? mark < 0
          ? token
          : quoted(change.title) + address
        : prefix + columns(address, change.edit)
    if (text.slice(node.startIndex, node.endIndex + 1) !== token) return unsupported()
    result = result.slice(0, node.startIndex) + next + result.slice(node.endIndex + 1)
  }
  return result
}

function updateColumns(sheet: Worksheet, edit: AxisEdit) {
  if (
    sheet.oleObjects.length ||
    sheet.controls.length ||
    sheet.hyperlinks.length ||
    sheet.legacyComments.length ||
    sheet.threadedComments?.length ||
    sheet.protectedRanges.length ||
    sheet.colBreaks.length ||
    sheet.sortState ||
    sheet.ignoredErrors.length ||
    sheet.cellWatches.length ||
    sheet.dataConsolidate ||
    sheet.scenarios ||
    sheet.drawing?.rawChildren?.length
  )
    return unsupported()
  const single = (col: number) => shift(col, col, edit)?.[0]
  const range = <T extends { minCol: number; maxCol: number }>(r: T): T[] => {
    const span = shift(r.minCol, r.maxCol, edit)
    return span ? [{ ...r, minCol: span[0], maxCol: span[1] }] : []
  }
  const merged = sheet.mergedCells
    .flatMap((r) => {
      const next = range(r)
      if (next.length && !single(r.minCol)) return unsupported()
      return next
    })
    .filter((r) => r.minRow !== r.maxRow || r.minCol !== r.maxCol)
  const dimensions = new Map<
    number,
    typeof sheet.columnDimensions extends Map<number, infer D> ? D : never
  >()
  for (const d of sheet.columnDimensions.values()) {
    const span = shift(d.min, d.max, edit)
    if (span) dimensions.set(span[0], { ...d, min: span[0], max: span[1] })
  }
  const commits: Array<() => void> = []
  for (const table of sheet.tables) {
    const box = rangeBoundaries(table.ref)
    if (
      edit.at <= box.maxCol &&
      (edit.at > box.minCol || (edit.count < 0 && edit.at - edit.count > box.minCol))
    )
      return unsupported()
    const span = range(box)[0] ?? unsupported()
    const ref = boundariesToRangeString(span)
    commits.push(() => {
      table.ref = ref
      if (table.autoFilter) table.autoFilter.ref = ref
    })
  }
  if (sheet.autoFilter) {
    const filter = sheet.autoFilter
    const box = rangeBoundaries(filter.ref)
    const next = range(box)[0] ?? unsupported()
    const filters = filter.filterColumns.flatMap((f) => {
      const col = single(box.minCol + f.colId)
      return col ? [{ ...f, colId: col - next.minCol }] : []
    })
    if (filter.sortState) return unsupported()
    commits.push(() => {
      filter.ref = boundariesToRangeString(next)
      filter.filterColumns = filters
    })
  }
  for (const item of sheet.drawing?.items ?? []) {
    if (item.raw || item.content.kind === 'unsupported') return unsupported()
    const a = item.anchor
    if (a.kind === 'absolute') continue
    for (const marker of a.kind === 'twoCell' ? [a.from, a.to] : [a.from]) {
      const next = single(marker.col + 1) ?? unsupported()
      commits.push(() => {
        marker.col = next - 1
      })
    }
  }
  const ranges = <T extends { sqref: { ranges: typeof sheet.mergedCells } }>(items: T[]) =>
    items.filter((item) => {
      const next = item.sqref.ranges.flatMap(range)
      commits.push(() => {
        item.sqref.ranges = next
      })
      return next.length > 0
    })
  const validations = ranges(sheet.dataValidations),
    conditions = ranges(sheet.conditionalFormatting)
  const pane = getFreezePanes(sheet)
  const nextPane = pane ? columns(pane, edit) : undefined
  if (nextPane === '#REF!') return unsupported()
  for (const row of sheet.rows.values()) for (const col of row.keys()) single(col)
  return () => {
    for (const commit of commits) commit()
    sheet.mergedCells = merged
    sheet.columnDimensions = dimensions
    sheet.dataValidations = validations
    sheet.conditionalFormatting = conditions
    if (nextPane && nextPane !== pane) setFreezePanes(sheet, nextPane)
    for (const row of sheet.rows.values()) {
      const cells = Array.from(row.values())
      row.clear()
      for (const cell of cells) {
        const col = single(cell.col)
        if (col) {
          cell.col = col
          row.set(col, cell)
        }
      }
    }
  }
}

// Plan every dependent change before touching the workbook. A failure must
// leave the open object usable even if the caller catches the exception.
export function restructure(book: Workbook, source: Worksheet, change: Change) {
  if (book.externalReferences?.length || book.pivotCaches?.length) return unsupported()
  const builder = new Engine.LexerTreeBuilder()
  const commits: Array<() => void> = []
  try {
    for (const entry of book.sheets) {
      if ('remove' in change && entry.sheet === source) continue
      if (entry.kind !== 'worksheet') return unsupported()
      if (
        entry.sheet.pivotTables?.length &&
        (!('remove' in change) ||
          entry.sheet.pivotTables.some((p) => p.source.sheet === source.title))
      )
        return unsupported()
      const sheet = entry.sheet
      const replace = (s: string) => rewrite(builder, s, sheet.title, source.title, change)
      for (const row of sheet.rows.values())
        for (const cell of row.values()) {
          if (!isFormulaValue(cell.value)) continue
          const formula = cell.value
          if (formula.t !== 'normal') return unsupported()
          const next = replace(formula.formula)
          if (next !== formula.formula)
            commits.push(() => {
              cell.value = { ...formula, formula: next, cachedValue: undefined }
            })
        }
      for (const dv of sheet.dataValidations)
        for (const key of ['formula1', 'formula2'] as const) {
          if (!dv[key]) continue
          const updated = replace(dv[key])
          commits.push(() => {
            dv[key] = updated
          })
        }
      for (const rule of sheet.conditionalFormatting.flatMap((c) => c.rules)) {
        const formulas = rule.formulas.map(replace)
        commits.push(() => {
          rule.formulas = formulas
        })
      }
      for (const item of sheet.drawing?.items ?? []) {
        if (item.content.kind !== 'chart') continue
        const plot = item.content.chart.space?.plotArea
        if (!plot) return unsupported()
        for (const chart of [plot.chart, ...(plot.additionalCharts ?? [])]) {
          if (!['bar', 'line', 'pie', 'area', 'doughnut', 'scatter'].includes(chart.kind))
            return unsupported()
          for (const series of chart.series) {
            const refs =
              'val' in series && 'cat' in series
                ? [series.cat, series.val]
                : 'yVal' in series
                  ? [series.xVal, series.yVal]
                  : unsupported()
            for (const data of [...refs, series.tx?.kind === 'ref' ? series.tx : undefined]) {
              if (!data) continue
              const ref = replace(data.ref)
              if (ref.includes('#REF!')) return unsupported()
              commits.push(() => {
                data.ref = ref
                if ('cache' in data) delete data.cache
              })
            }
          }
        }
      }
    }
    for (const name of book.definedNames) {
      if (
        'remove' in change &&
        name.scope !== undefined &&
        book.sheets[name.scope]?.sheet === source
      )
        continue
      const next = rewrite(
        builder,
        name.value,
        name.scope === undefined ? '' : (book.sheets[name.scope]?.sheet.title ?? ''),
        source.title,
        change
      )
      if (next !== name.value)
        commits.push(() => {
          name.value = next
        })
    }
    if ('remove' in change) return
    if ('edit' in change) commits.push(updateColumns(source, change.edit))
    else renameSheet(book, source.title, change.title)
    for (const commit of commits) commit()
    book.calcProperties = { ...book.calcProperties, fullCalcOnLoad: true, calcCompleted: false }
    book.passthrough?.delete('xl/calcChain.xml')
  } finally {
    builder.dispose()
  }
}
