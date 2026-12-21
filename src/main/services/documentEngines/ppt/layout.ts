import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { Resvg } from '@resvg/resvg-js'
import { DOMParser } from '@xmldom/xmldom'
import {
  getShapeId,
  getShapeBoundsResolved,
  type PresentationData,
  type SlideData,
  type SlideShapeData
} from '@office-kit/pptx'
import { writeFile } from 'node:fs/promises'
import { createPptTextMeasurer, renderPptSvg } from '../../../../shared/pptTextMeasurer'
import type { Bounds, TextMeasurement } from './index'
import { points } from './geometry'

const ctx = createCanvas(1, 1).getContext('2d')
const measureText = createPptTextMeasurer(ctx)
export const renderPptSlideSvg = (
  data: PresentationData,
  slide: SlideData,
  includeShapeIds = false
) => renderPptSvg(data, slide, measureText, includeShapeIds)

export async function preview(data: PresentationData, slide: SlideData, file: string) {
  const image = new Resvg(renderPptSlideSvg(data, slide)).render()
  await writeFile(file, image.asPng(), { flag: 'wx' })
  return { path: file, width: image.width, height: image.height }
}

const px = (element: Element, key: string) => Number(element.getAttribute(key))
const pt = (v: number) => v * 0.75

export function measure(
  data: PresentationData,
  slide: SlideData,
  shape: SlideShapeData,
  cell?: string
): TextMeasurement {
  const group = renderedGroups(data, slide).get(getShapeId(shape))
  if (!cell) return measureShape(data, shape, group)
  const target =
    group &&
    Array.from(group.getElementsByTagName('g')).find(
      (g) => g.getAttribute('data-pptx-cell') === cell
    )
  return measureRendered(target, null, true)
}

// SVG text positions are local to the shape's containing group. Its page
// bounding rectangle already includes rotation and ancestor transforms.
export function measureShape(data: PresentationData, shape: SlideShapeData, group?: Element) {
  const box = getShapeBoundsResolved(data, shape)
  return measureRendered(
    group,
    box ? { x: points(box.x), y: points(box.y), width: points(box.w), height: points(box.h) } : null
  )
}

export function renderedGroups(data: PresentationData, slide: SlideData) {
  const doc = new DOMParser().parseFromString(renderPptSlideSvg(data, slide), 'image/svg+xml')
  const groups = new Map<number, Element>()
  for (const group of Array.from(doc.getElementsByTagName('g'))) {
    const id = group.getAttribute('data-pptx-shape-id')
    if (id) groups.set(Number(id), group)
  }
  return groups
}

// The renderer lays out text at its scaled size, then wraps it in an
// inverse scale to keep the font size constant inside a resized group.
function localTextScale(line: Element, target: Element) {
  for (let node = line.parentNode; node && node !== target; node = node.parentNode) {
    if (node.nodeType !== 1) continue
    const transform = (node as Element).getAttribute('transform')
    const scale = transform?.match(/^scale\(([\d.]+)[ ,]+([\d.]+)\)$/u)
    if (scale) return { sx: Number(scale[1]), sy: Number(scale[2]) }
  }
  return { sx: 1, sy: 1 }
}

export function measureRendered(
  target: Element | undefined,
  bounds: Bounds | null,
  cell = false
): TextMeasurement {
  const rect = cell && target ? target.getElementsByTagName('rect')[0] : null
  const box = rect
    ? {
        x: pt(px(rect, 'x')),
        y: pt(px(rect, 'y')),
        width: pt(px(rect, 'width')),
        height: pt(px(rect, 'height'))
      }
    : bounds
  const fontFallback = new Set<string>()
  const unresolved = (): TextMeasurement => ({
    width: box?.width ?? null,
    height: box?.height ?? null,
    requiredHeight: null,
    lines: null,
    fits: null,
    overflow: null,
    approximate: true,
    fontFallback: [...fontFallback]
  })
  if (!target || !box || (cell && !rect)) return unresolved()
  const lines = new Set<number>()
  let left = Infinity,
    top = Infinity,
    right = -Infinity,
    bottom = -Infinity
  for (const line of Array.from(target.getElementsByTagName('text'))) {
    const { sx, sy } = localTextScale(line, target)
    const spans = Array.from(line.getElementsByTagName('tspan')).map((span) => {
      const family = span.getAttribute('font-family')?.split(',')[0] || 'sans-serif'
      if (!GlobalFonts.has(family)) fontFallback.add(family)
      const sizePx = px(span, 'font-size')
      const value = span.textContent ?? ''
      const { widthPx } = measureText(value, {
        family,
        sizePx,
        bold: px(span, 'font-weight') >= 600 || span.getAttribute('font-weight') === 'bold',
        italic: span.getAttribute('font-style') === 'italic',
        letterSpacingPx: px(span, 'letter-spacing')
      })
      return { widthPx, metrics: ctx.measureText(value) }
    })
    const width = spans.reduce((sum, span) => sum + span.widthPx, 0)
    const align = line.getAttribute('text-anchor')
    let x = px(line, 'x') - (align === 'end' ? width : align === 'middle' ? width / 2 : 0)
    const y = px(line, 'y')
    lines.add(y)
    for (const { metrics, widthPx } of spans) {
      left = Math.min(left, pt(sx * x))
      top = Math.min(top, pt(sy * (y - metrics.actualBoundingBoxAscent)))
      right = Math.max(right, pt(sx * (x + widthPx)))
      bottom = Math.max(bottom, pt(sy * (y + metrics.actualBoundingBoxDescent)))
      x += widthPx
    }
  }
  if (![left, top, right, bottom].every(Number.isFinite)) return unresolved()
  const overflow = {
    top: Math.max(0, box.y - top),
    bottom: Math.max(0, bottom - box.y - box.height),
    left: Math.max(0, box.x - left),
    right: Math.max(0, right - box.x - box.width)
  }
  return {
    width: box.width,
    height: box.height,
    lines: lines.size,
    requiredHeight: bottom - Math.min(top, box.y),
    fits: Math.max(...Object.values(overflow)) <= 0.75,
    overflow,
    fontFallback: [...fontFallback],
    approximate: true
  }
}
