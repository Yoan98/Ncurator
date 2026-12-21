import { DocumentError } from '../runtime/file'
import { parseColor } from '../runtime/options'
import { chartNS, editChart, type ChartSource } from './chartParts'
import { readChart } from './chartData'

const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/main'
const children = (node: Element) =>
  Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1)
const find = (node: Element, name: string, ns = chartNS) =>
  children(node).find((child) => child.localName === name && child.namespaceURI === ns)

function ensure(parent: Element, name: string, after: string[], ns = chartNS) {
  const existing = find(parent, name, ns)
  if (existing) return existing
  const node = parent.ownerDocument!.createElementNS(ns, (ns === drawing ? 'a:' : 'c:') + name)
  const next = children(parent).find((child) => !after.includes(child.localName))
  return parent.insertBefore(node, next ?? null)
}

// setChartSpec rebuilds the whole chart and workbook. Preserve the original
// formatting, extensions and relationship ids by editing the title text alone.
export function setChartTitle(source: ChartSource, value: string | null) {
  if (value !== null && typeof value !== 'string') throw new DocumentError('INVALID_TEXT')
  editChart(source, (chart) => {
    const current = find(chart, 'title')
    if (!value) {
      if (current) chart.removeChild(current)
      ensure(chart, 'autoTitleDeleted', []).setAttribute('val', '1')
      return
    }
    const title = ensure(chart, 'title', [])
    const tx = ensure(title, 'tx', [])
    if (find(tx, 'strRef')) throw new DocumentError('UNSUPPORTED_CHART')
    const rich = ensure(tx, 'rich', [])
    ensure(rich, 'bodyPr', [], drawing)
    const para = ensure(rich, 'p', ['bodyPr', 'lstStyle'], drawing)
    const run = ensure(para, 'r', ['pPr'], drawing)
    const text = ensure(run, 't', ['rPr'], drawing)
    for (const node of Array.from(rich.getElementsByTagNameNS(drawing, 't')))
      if (node !== text) node.textContent = ''
    text.textContent = value
    find(chart, 'autoTitleDeleted')?.setAttribute('val', '0')
  })
}

const fills = ['noFill', 'solidFill', 'gradFill', 'blipFill', 'pattFill', 'grpFill']
function paint(node: Element, color: string | null) {
  const previous = children(node).find(
    (el) => el.namespaceURI === drawing && fills.includes(el.localName)
  )
  if (previous) node.removeChild(previous)
  if (!color) return
  const fill = ensure(node, 'solidFill', ['xfrm', 'prstGeom', 'custGeom'], drawing)
  const rgb = ensure(fill, 'srgbClr', [], drawing)
  rgb.setAttribute('val', color.slice(1).toUpperCase())
  const opacity = previous?.getElementsByTagNameNS(drawing, 'alpha')[0]
  if (opacity) rgb.appendChild(opacity.cloneNode(true))
}

export function setSeriesColor(
  source: ChartSource,
  index: number,
  value: string | readonly (string | null)[]
) {
  const spec = readChart(source.shape)
  const series = spec.series[index]
  if (!series) throw new DocumentError('STALE_REF')
  editChart(source, (chart) => {
    const plot = find(chart, 'plotArea')
    const items =
      plot &&
      children(plot).flatMap((group) =>
        children(group).filter((node) => node.namespaceURI === chartNS && node.localName === 'ser')
      )
    if (!items || items.length !== spec.series.length) throw new DocumentError('UNSUPPORTED_CHART')
    const ser = items[index]
    if (typeof value === 'string') {
      const color = parseColor(value)
      const props = ensure(ser, 'spPr', ['idx', 'order', 'tx'])
      paint(props, color)
      if ((series.chartKind ?? spec.kind) === 'line')
        paint(ensure(props, 'ln', ['solidFill'], drawing), color)
      return
    }
    if (!Array.isArray(value) || value.length !== series.values.length)
      throw new DocumentError('CHART_SIZE_MISMATCH')
    const points = new Map<string, Element>()
    // Insert new overrides before labels and cached data, in schema order.
    const next = children(ser).find((node) => {
      if (node.localName === 'dPt') {
        const id = find(node, 'idx')?.getAttribute('val')
        if (id) points.set(id, node)
      }
      return [
        'dLbls',
        'trendline',
        'errBars',
        'cat',
        'val',
        'xVal',
        'yVal',
        'shape',
        'smooth',
        'extLst'
      ].includes(node.localName)
    })
    for (const [i, raw] of value.entries()) {
      const color = raw === null ? null : parseColor(raw)
      let point = points.get(String(i))
      if (!point) {
        if (!color) continue
        point = ser.insertBefore(ser.ownerDocument!.createElementNS(chartNS, 'c:dPt'), next ?? null)
        ensure(point, 'idx', []).setAttribute('val', String(i))
      }
      const props = ensure(point, 'spPr', [
        'idx',
        'invertIfNegative',
        'marker',
        'bubble3D',
        'explosion'
      ])
      paint(props, color)
      if (!children(props).length) point.removeChild(props)
      if (children(point).every((el) => el.localName === 'idx')) ser.removeChild(point)
    }
  })
}
