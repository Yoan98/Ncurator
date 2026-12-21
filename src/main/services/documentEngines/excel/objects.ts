import { posix } from 'node:path'
import { relsFromBytes } from '@office-kit/xlsx/packaging'
import {
  parseXml,
  findChild,
  qname,
  DRAWING_NS,
  SHEET_DRAWING_NS,
  REL_NS,
  IMAGE_NS
} from '@office-kit/xlsx/xml'
import { rgb, invalidOptions } from '../runtime/options'
import { z } from 'zod'
import { addDxf, makePatternFill, rgbColor } from '@office-kit/xlsx/styles'
import {
  makeScatterChart,
  makeScatterSeries,
  makeAreaChart,
  makePieChart,
  makeDoughnutChart,
  makeBarChart,
  makeLineChart,
  makeBarSeries,
  makeChartSpace
} from '@office-kit/xlsx/chart'
import {
  type DrawingItem,
  listChartsOnSheet,
  addChartAt,
  makeColor,
  makeSolidFill,
  makeSrgbColor
} from '@office-kit/xlsx/drawing'
import { getSheet, type Workbook } from '@office-kit/xlsx/workbook'
import {
  makeCfRule,
  addConditionalFormatting,
  makeConditionalFormatting,
  getCell,
  makeDataValidation,
  addDataValidation,
  type Worksheet
} from '@office-kit/xlsx/worksheet'
import { cellValueAsPrimitive, isFormulaValue } from '@office-kit/xlsx/cell'
import {
  columnLetterFromIndex,
  parseSheetRange,
  rangeBoundaries,
  isValidCellRef,
  isValidRangeRef
} from '@office-kit/xlsx/utils'
import type { ChartInfo, ChartLabels, SheetChart, Validation } from './index'
import { quoted } from './structure'
import { DocumentError } from '../runtime/file'

const rule = z.strictObject({
  type: z.enum(['whole', 'decimal', 'list', 'date', 'time', 'textLength', 'custom']),
  operator: z
    .enum([
      'between',
      'notBetween',
      'equal',
      'notEqual',
      'greaterThan',
      'lessThan',
      'greaterThanOrEqual',
      'lessThanOrEqual'
    ])
    .optional(),
  formula1: z.string().min(1),
  formula2: z.string().min(1).optional(),
  allowBlank: z.boolean().optional(),
  error: z.string().optional()
})
export function validation(sheet: Worksheet, address: string, options: Validation) {
  const { data } = rule.safeParse(options)
  if (
    !data ||
    (!['custom', 'list'].includes(data.type) &&
      ['between', 'notBetween'].includes(data.operator ?? 'between') &&
      !data.formula2)
  )
    throw new DocumentError('INVALID_VALIDATION')
  addDataValidation(sheet, makeDataValidation({ ...data, sqref: address, showErrorMessage: true }))
}

export function highlight(
  book: Workbook,
  sheet: Worksheet,
  address: string,
  formula: string,
  fill: string
) {
  const color = rgb.safeParse(fill)
  if (!color.success || !formula.startsWith('=') || formula.length < 2)
    throw new DocumentError('INVALID_CONDITION')
  const dxfId = addDxf(book.styles, {
    fill: makePatternFill({ patternType: 'solid', bgColor: rgbColor('FF' + color.data.slice(1)) })
  })
  const priority =
    sheet.conditionalFormatting.reduce(
      (max, c) => c.rules.reduce((n, r) => Math.max(n, r.priority), max),
      0
    ) + 1
  addConditionalFormatting(
    sheet,
    makeConditionalFormatting({
      sqref: address,
      rules: [makeCfRule({ type: 'expression', formulas: [formula.slice(1)], dxfId, priority })]
    })
  )
}

export function absolute(ref: string) {
  if (!isValidRangeRef(ref)) throw new DocumentError('INVALID_ADDRESS')
  const b = rangeBoundaries(ref)
  const cell = (col: number, row: number) => '$' + columnLetterFromIndex(col) + '$' + row
  const a = cell(b.minCol, b.minRow),
    z = cell(b.maxCol, b.maxRow)
  return a === z ? a : a + ':' + z
}
function source(book: Workbook, current: Worksheet, ref: string) {
  const { sheet, range, bounds } = ref.includes('!')
    ? parseSheetRange(ref)
    : { sheet: current.title, range: ref, bounds: rangeBoundaries(ref) }
  if (
    !getSheet(book, sheet) ||
    (bounds.minCol !== bounds.maxCol && bounds.minRow !== bounds.maxRow)
  )
    throw new DocumentError('INVALID_CHART_RANGE')
  return {
    ref: quoted(sheet) + absolute(range),
    size: Math.max(bounds.maxRow - bounds.minRow, bounds.maxCol - bounds.minCol) + 1
  }
}
const seriesColors = ['2E75B6', 'DB7026', '24866C', '7B60A4', 'C74653', '418696']
const dimensions = z.number().finite().positive().optional()
const chartInput = z.strictObject({
  kind: z.enum(['column', 'bar', 'line', 'pie', 'doughnut', 'area', 'scatter']),
  title: z.string().optional(),
  categories: z.string().min(1),
  series: z
    .array(
      z.strictObject({
        name: z.string().min(1),
        values: z.string().min(1),
        kind: z.enum(['line', 'column']).optional()
      })
    )
    .min(1),
  at: z.string().refine((s) => isValidCellRef(s)),
  widthPx: dimensions,
  heightPx: dimensions
})
export function addChart(book: Workbook, sheet: Worksheet, chart: SheetChart) {
  const { data, error } = chartInput.safeParse(chart)
  if (!data) throw invalidOptions('INVALID_CHART', 'SheetChart', error)
  const categories = source(book, sheet, data.categories)
  const series = data.series.map((s, idx) => {
    const values = source(book, sheet, s.values)
    if (values.size !== categories.size) throw new DocumentError('CHART_SIZE_MISMATCH')
    const item = makeBarSeries({
      idx,
      tx: { kind: 'literal', value: s.name },
      val: { ref: values.ref },
      cat: { ref: categories.ref }
    })
    // Without a theme, Calc can draw the axes but leave the series invisible.
    if (!book.themeXml && data.kind !== 'pie' && data.kind !== 'doughnut') {
      const color = makeSrgbColor(seriesColors[idx % seriesColors.length])
      const fill = makeSolidFill(makeColor(color))
      item.spPr = (s.kind ?? data.kind) === 'line' ? { ln: { fill, w: 25400 } } : { fill }
    }
    return item
  })
  const horizontal = data.kind === 'bar'
  if (data.kind === 'pie' && series.length !== 1) throw new DocumentError('INVALID_SERIES_COUNT')
  const circular = data.kind === 'pie' || data.kind === 'doughnut'
  const kinds = data.series.map((s) => s.kind ?? data.kind)
  if (data.series.some((s) => s.kind) && !['line', 'column'].includes(data.kind))
    throw new DocumentError('INVALID_SERIES_KIND')
  const lines = series.filter((_, i) => kinds[i] === 'line')
  const columns = series.filter((_, i) => kinds[i] === 'column')
  const combo = lines.length > 0 && columns.length > 0
  const primaryPlot = () => {
    switch (data.kind) {
      case 'pie':
        return makePieChart({ series, varyColors: true })
      case 'doughnut':
        return makeDoughnutChart({ series, varyColors: true })
      case 'area':
        return makeAreaChart({ series })
      case 'scatter':
        return makeScatterChart({
          scatterStyle: 'marker',
          series: series.map((s) =>
            makeScatterSeries({ idx: s.idx, tx: s.tx, xVal: { ref: s.cat!.ref }, yVal: s.val })
          )
        })
      case 'bar':
        return makeBarChart({ series, barDir: 'bar' })
      default:
        return columns.length
          ? makeBarChart({ series: columns, barDir: 'col' })
          : makeLineChart({ series: lines })
    }
  }
  const space = makeChartSpace({
    title: data.title,
    plotArea: {
      chart: primaryPlot(),
      additionalCharts: combo ? [makeLineChart({ series: lines })] : undefined,
      ...(circular
        ? {}
        : data.kind === 'scatter'
          ? {
              valAx: { axId: 1, crossAx: 2, position: 'b' },
              additionalValAx: [{ axId: 2, crossAx: 1, position: 'l' }]
            }
          : {
              catAx: { axId: 1, crossAx: 2, position: horizontal ? 'l' : 'b' },
              valAx: { axId: 2, crossAx: 1, position: horizontal ? 'b' : 'l', majorGridlines: true }
            })
    }
  })
  addChartAt(
    sheet,
    data.at,
    { space },
    { widthPx: data.widthPx ?? 540, heightPx: data.heightPx ?? 300 }
  )
}

// All plots in a combination chart share one series order for reading,
// diagnostics and label edits.
function chartData(item: DrawingItem) {
  const space = item.content.kind === 'chart' ? item.content.chart.space : undefined
  const plot = space?.plotArea
  const series = plot
    ? [plot.chart, ...(plot.additionalCharts ?? [])].flatMap((chart) => {
        const kind = chart.kind === 'bar' ? (chart.barDir === 'col' ? 'column' : 'bar') : chart.kind
        return chart.series.map((s) => ({
          kind,
          data:
            'val' in s
              ? s
              : 'yVal' in s && chart.kind === 'scatter'
                ? {
                    scatter: true,
                    get tx() {
                      return s.tx
                    },
                    set tx(value) {
                      s.tx = value
                    },
                    val: s.yVal,
                    cat: s.xVal
                  }
                : undefined
        }))
      })
    : []
  return { space, series }
}

export function chartInfo(sheet: Worksheet): readonly ChartInfo[] {
  return Object.freeze(
    listChartsOnSheet(sheet).map((item, i) => {
      const { space, series } = chartData(item)
      const title = space?.title
      const text = title?.tx?.paragraphs
        .map((p) => p.runs.map((r) => (r.kind === 'br' ? '\n' : r.t)).join(''))
        .join('\n')
      return Object.freeze({
        index: i + 1,
        title: text ?? title?.text ?? null,
        series: Object.freeze(
          series.map(({ kind, data }) =>
            Object.freeze({
              kind,
              name: data?.tx?.kind === 'literal' ? data.tx.value : undefined,
              nameRef: data?.tx?.kind === 'ref' ? data.tx.ref : undefined,
              categories: data?.cat?.ref,
              values: data?.val.ref
            })
          )
        )
      })
    })
  )
}

const labelInput = z.strictObject({
  title: z.string().min(1).optional(),
  seriesNames: z.array(z.string().min(1)).min(1).optional()
})
export function setChartLabels(sheet: Worksheet, index: number, labels: ChartLabels) {
  const items = listChartsOnSheet(sheet)
  if (!Number.isSafeInteger(index) || index < 1 || index > items.length)
    throw new DocumentError('INVALID_INDEX', {
      parameter: 'index',
      actual: index,
      min: 1,
      max: items.length
    })
  const { data, error } = labelInput.safeParse(labels)
  if (!data || (!data.title && !data.seriesNames))
    throw invalidOptions('INVALID_CHART', 'ChartLabels', error)
  const { space, series } = chartData(items[index - 1])
  if (!space) throw new DocumentError('UNSUPPORTED_CHART')
  const { title, seriesNames } = data
  if (seriesNames) {
    if (seriesNames.length !== series.length) throw new DocumentError('CHART_SIZE_MISMATCH')
    if (series.some((s) => !s.data || s.data.tx?.kind === 'ref'))
      throw new DocumentError('UNSUPPORTED_CHART_LABEL')
  }
  // Only replace plain text. Keep the native run and all its formatting.
  if (title) {
    const paragraphs = space.title?.tx?.paragraphs
    if (paragraphs) {
      const run = paragraphs[0]?.runs[0]
      if (paragraphs.length !== 1 || paragraphs[0].runs.length !== 1 || run?.kind !== 'r')
        throw new DocumentError('UNSUPPORTED_CHART_LABEL')
      run.t = title
    } else space.title = { ...space.title, text: title }
  }
  if (seriesNames)
    series.forEach(({ data }, i) => {
      if (data) data.tx = { kind: 'literal', value: seriesNames[i] }
    })
}

function* chartLinks(sheet: Worksheet) {
  for (const [index, item] of listChartsOnSheet(sheet).entries()) {
    const { series } = chartData(item)
    if (!series.length) yield { chart: index + 1, series: undefined, data: undefined }
    for (const [n, s] of series.entries()) yield { chart: index + 1, series: n + 1, data: s.data }
  }
}

function values(book: Workbook, ref: string) {
  if (!ref || ref.includes('[')) return 'unchecked'
  if (ref.includes('#REF!')) return 'broken'
  try {
    const { sheet, bounds: b, range } = parseSheetRange(ref)
    if (
      !isValidRangeRef(range.replaceAll('$', '')) ||
      (b.maxCol !== b.minCol && b.maxRow !== b.minRow)
    )
      return 'unchecked'
    const data = getSheet(book, sheet)
    if (!data) return 'broken'
    const result: (string | number)[] = []
    for (let row = b.minRow; row <= b.maxRow; row++) {
      for (let col = b.minCol; col <= b.maxCol; col++) {
        const val = getCell(data, row, col)?.value ?? null
        if (isFormulaValue(val) && (val.cachedValueType === 'error' || isCellImage(val.formula)))
          return 'unchecked'
        const v = isFormulaValue(val) ? val.cachedValue : cellValueAsPrimitive(val)
        if (v === null) return 'gap'
        if (typeof v !== 'number' && typeof v !== 'string') return 'unchecked'
        result.push(v)
      }
    }
    return result
  } catch {
    return 'unchecked'
  }
}

export function refreshCharts(book: Workbook) {
  for (const entry of book.sheets) {
    if (entry.kind !== 'worksheet') continue
    for (const { data } of chartLinks(entry.sheet)) {
      if (!data) continue
      // A local edit must not discard the only available cache of a linked
      // workbook, named range or series the calculation engine cannot read.
      const next = values(book, data.val.ref)
      if (Array.isArray(next) && next.every((n): n is number => typeof n === 'number'))
        data.val.cache = next
      else if (next === 'gap' || Array.isArray(next)) delete data.val.cache
      if (data.cat) {
        const labels = values(book, data.cat.ref)
        if (labels === 'gap') delete data.cat.cache
        if (Array.isArray(labels)) {
          if ('scatter' in data) {
            if (labels.every((n): n is number => typeof n === 'number')) data.cat.cache = labels
            else delete data.cat.cache
          } else {
            data.cat.cache = labels
            data.cat.cacheKind = labels.every((x) => typeof x === 'number') ? 'num' : 'str'
          }
        }
      }
    }
  }
}

export function checkCharts(book: Workbook, sheet: Worksheet, checkCache: boolean) {
  const issues: { sheet: string; address: string; code: string; chart: number; series: number }[] =
    []
  let checked = 0,
    unchecked = 0
  for (const { chart, series, data } of chartLinks(sheet)) {
    if (!data || series === undefined) {
      unchecked++
      continue
    }
    const points = values(book, data.val.ref)
    const labels = data.cat ? values(book, data.cat.ref) : undefined
    const report = (code: string, address: string) =>
      issues.push({ sheet: sheet.title, address, code, chart, series })
    if (points === 'broken' || labels === 'broken') {
      report('CHART_BROKEN_REFERENCE', points === 'broken' ? data.val.ref : data.cat!.ref)
    } else if (!Array.isArray(points) || (labels !== undefined && !Array.isArray(labels))) {
      unchecked++
      continue
    } else if (labels && labels.length !== points.length) {
      report('CHART_SIZE_MISMATCH', data.val.ref)
    } else if ('scatter' in data && labels?.some((n) => typeof n !== 'number')) {
      report('CHART_NON_NUMERIC', data.cat!.ref)
    } else if (!points.every((n) => typeof n === 'number')) {
      report('CHART_NON_NUMERIC', data.val.ref)
    } else if (checkCache) {
      const cache = data.val.cache
      if (
        cache &&
        (cache.length !== points.length ||
          points.some((n, i) => Math.abs(n - cache[i]) > 1e-10 * Math.max(1, Math.abs(n))))
      )
        report('CHART_STALE_CACHE', data.val.ref)
      const cats = data.cat?.cache
      if (
        labels &&
        cats &&
        (labels.length !== cats.length || labels.some((n, i) => String(n) !== String(cats[i])))
      )
        report('CHART_STALE_CACHE', data.cat!.ref)
    }
    checked++
  }
  return { checked, unchecked, issues }
}

// WPS caches a reference to a picture instead of a scalar result.
export const isCellImage = (formula: string) => /^(?:_xlfn\.)?DISPIMG\s*\(/iu.test(formula)

// A DISPIMG formula refers to a named picture, which in turn references a media part.
// Only local, unambiguous relationships with actual bytes count as resolved.
export function cellImageNames(book: Workbook) {
  const names = new Set<string>()
  const repeated = new Set<string>()
  const parts = book.passthrough
  const target = book.workbookRelsExtras?.find(
    (link) => link.type === 'http://www.wps.cn/officeDocument/2020/cellImage'
  )?.target
  if (!parts || !target) return names
  const part = posix.resolve('/xl', target).slice(1)
  const dir = posix.dirname(part)
  const table = parts.get(part),
    links = parts.get(posix.join(dir, '_rels', posix.basename(part) + '.rels'))
  if (!table || !links) return names
  const media = new Set(
    relsFromBytes(links)
      .rels.filter(
        (link) =>
          link.type === IMAGE_NS &&
          link.targetMode !== 'External' &&
          parts.get(posix.resolve('/', dir, link.target).slice(1))?.length
      )
      .map((link) => link.id)
  )
  const tag = (local: string) => qname(SHEET_DRAWING_NS, local)
  for (const cell of parseXml(table).children) {
    const picture = findChild(cell, tag('pic'))
    if (!picture) continue
    const props = findChild(picture, tag('nvPicPr')),
      fill = findChild(picture, tag('blipFill'))
    const name = props && findChild(props, tag('cNvPr'))?.attrs.name
    const id = fill && findChild(fill, qname(DRAWING_NS, 'blip'))?.attrs[qname(REL_NS, 'embed')]
    if (!name) continue
    if (names.has(name) || !id || !media.has(id)) repeated.add(name)
    else names.add(name)
  }
  for (const name of repeated) names.delete(name)
  return names
}
