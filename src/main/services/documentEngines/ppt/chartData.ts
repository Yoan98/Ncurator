import { rgb, invalidOptions } from '../runtime/options'
import * as ppt from '@office-kit/pptx'
import { z } from 'zod'
import { DocumentError } from '../runtime/file'
import type { ChartData } from './index'

const labels = z.array(z.string()).min(1)
const values = z.array(z.number().finite().nullable()).min(1)
const color = rgb.optional()
const series = z.strictObject({
  name: z.string().min(1),
  values,
  color,
  pointColors: z.array(rgb.nullable()).optional()
})
const input = z.strictObject({
  kind: z.enum(['bar', 'column', 'line', 'area', 'pie', 'doughnut']),
  categories: labels,
  series: z.array(series).min(1),
  title: z.string().optional(),
  legend: z.enum(['top', 'bottom', 'left', 'right', 'none']).optional(),
  gapWidthPct: z.number().int().min(0).max(500).optional(),
  gridlines: z.boolean().optional(),
  valueAxis: z
    .strictObject({
      min: z.number().optional(),
      max: z.number().optional(),
      majorUnit: z.number().positive().optional(),
      numberFormat: z.string().optional()
    })
    .optional(),
  dataLabels: z
    .strictObject({
      showValue: z.boolean().optional(),
      showCategory: z.boolean().optional(),
      showSeriesName: z.boolean().optional(),
      showPercent: z.boolean().optional(),
      numberFormat: z.string().optional(),
      color,
      fontSize: z.number().positive().optional(),
      bold: z.boolean().optional()
    })
    .optional()
})

function validate(categories: readonly string[], series: ChartData['series']) {
  if (
    series.some(
      (s) =>
        s.values.length !== categories.length ||
        (s.pointColors && s.pointColors.length !== categories.length)
    )
  )
    throw new DocumentError('CHART_SIZE_MISMATCH')
  if (new Set(series.map((s) => s.name)).size !== series.length)
    throw new DocumentError('AMBIGUOUS_SERIES')
}

export function chartSpec(data: ChartData): ppt.ChartSpec {
  const { data: spec, error } = input.safeParse(data)
  if (!spec) throw invalidOptions('INVALID_CHART', 'ChartData', error)
  validate(spec.categories, spec.series)
  const { kind, categories, series, title } = spec
  const labels = spec.dataLabels
  const legend = { top: 't', bottom: 'b', left: 'l', right: 'r', none: null } as const
  const common = {
    ...(spec.legend ? { legend: { position: legend[spec.legend] } } : {}),
    ...(labels
      ? {
          dataLabels: {
            showValue: labels.showValue ?? !labels.showPercent,
            showCategory: labels.showCategory ?? false,
            showSeriesName: labels.showSeriesName ?? false,
            showPercent: labels.showPercent ?? false,
            numberFormat: labels.numberFormat,
            textStyle: { color: labels.color, sizePt: labels.fontSize, bold: labels.bold }
          }
        }
      : {})
  }
  if (spec.gapWidthPct !== undefined && !['column', 'bar'].includes(kind))
    throw new DocumentError('INVALID_CHART')
  if (kind === 'pie' || kind === 'doughnut') {
    if (spec.valueAxis || spec.gridlines !== undefined) throw new DocumentError('INVALID_CHART')
    if (series.length !== 1) throw new DocumentError('CHART_SIZE_MISMATCH')
    const single = { ...common, categories, series: [series[0]] as const, title }
    return kind === 'pie' ? { kind, ...single } : { kind, ...single }
  }
  if (labels?.showPercent) throw new DocumentError('INVALID_CHART')
  if (
    spec.valueAxis?.min !== undefined &&
    spec.valueAxis.max !== undefined &&
    spec.valueAxis.min >= spec.valueAxis.max
  )
    throw new DocumentError('INVALID_CHART')
  const chart = {
    ...common,
    categories,
    series,
    title,
    valueAxis: spec.valueAxis,
    valueAxisMajorGridlines: spec.gridlines
  }
  if (kind === 'bar' || kind === 'column') return { ...chart, kind, gapWidthPct: spec.gapWidthPct }
  return { ...chart, kind }
}

export function readChart(shape: ppt.SlideShapeData) {
  const spec = ppt.getShapeChartSpec(shape)
  if (!spec) throw new DocumentError('UNSUPPORTED_CHART')
  return spec
}

// Pass the existing names, in order, to the library's data-only path. Its
// series replacement path rebuilds the chart and can discard custom styling.
export function updateChart(
  shape: ppt.SlideShapeData,
  change: { index: number; values: readonly (number | null)[] } | { categories: readonly string[] }
) {
  const spec = readChart(shape)
  if (!input.shape.kind.safeParse(spec.kind).success)
    throw new DocumentError('UNSUPPORTED_CHART', spec.kind)
  const next = spec.series.map((s) => ({ name: s.name, values: s.values }))
  let categories = spec.categories
  if ('index' in change) {
    const parsed = values.safeParse(change.values)
    if (!parsed.success) throw new DocumentError('INVALID_CHART_VALUES')
    if (!next[change.index]) throw new DocumentError('STALE_REF')
    next[change.index].values = parsed.data
  } else {
    const parsed = labels.safeParse(change.categories)
    if (!parsed.success) throw new DocumentError('INVALID_CATEGORIES')
    categories = parsed.data
  }
  validate(categories, next)
  ppt.setChartData({ shape, spec }, 'index' in change ? { series: next } : { categories })
  const check = readChart(shape)
  if (
    check.series.length !== next.length ||
    check.categories.length !== categories.length ||
    check.categories.some((label, i) => label !== categories[i]) ||
    check.series.some(
      (s, i) =>
        s.name !== next[i].name ||
        s.values.length !== next[i].values.length ||
        s.values.some((v, j) => v !== next[i].values[j])
    )
  ) {
    throw new DocumentError('CHART_UPDATE_FAILED')
  }
}
