import * as ppt from '@office-kit/pptx'
import { DocumentError } from '../runtime/file'
import type { Bounds, InheritedElement } from './index'

const unit = 12700
export const points = (amount: number) => amount / unit
export function dimension(value: number, positive = false) {
  const amount = Math.round(value * unit)
  if (!Number.isFinite(value) || !Number.isSafeInteger(amount) || (positive && amount < 1))
    throw new DocumentError('INVALID_BOUNDS')
  return ppt.emu(amount)
}

export function nativeBounds(b: Bounds): ppt.ShapeBounds {
  if (!b || Object.keys(b).some((k) => !['x', 'y', 'width', 'height'].includes(k)))
    throw new DocumentError('INVALID_BOUNDS')
  return {
    x: dimension(b.x),
    y: dimension(b.y),
    w: dimension(b.width, true),
    h: dimension(b.height, true)
  }
}

type Point = { x: number; y: number }
function rotate(points: Point[], box: ppt.ShapeBounds, shape: ppt.SlideShapeData) {
  const radians = (ppt.getShapeRotation(shape) * Math.PI) / 180
  const flip = ppt.getShapeFlip(shape)
  const cx = box.x + box.w / 2,
    cy = box.y + box.h / 2
  const cos = Math.cos(radians),
    sin = Math.sin(radians)
  for (const p of points) {
    const dx = (p.x - cx) * (flip?.horizontal ? -1 : 1),
      dy = (p.y - cy) * (flip?.vertical ? -1 : 1)
    p.x = cx + dx * cos - dy * sin
    p.y = cy + dx * sin + dy * cos
  }
}

// Group transforms map chOff/chExt to off/ext in the parent, then flip and
// rotate about the outer centre. Enclose the original four corners only once.
export function groupParents(slide: ppt.SlideData) {
  return parentsOf(ppt.getSlideShapes(slide))
}

function parentsOf(shapes: readonly ppt.SlideShapeData[]) {
  const parents = new Map<number, ppt.SlideShapeData>()
  for (const group of shapes) {
    if (ppt.getShapeKind(group) !== 'group') continue
    for (const child of ppt.getGroupChildren(group)) parents.set(ppt.getShapeId(child), group)
  }
  return parents
}
export function inheritedElements(
  file: ppt.PresentationData,
  slide: ppt.SlideData
): readonly InheritedElement[] {
  const layout = ppt.getSlideLayout(slide)
  if (!layout || ppt.isSlideBackgroundGraphicsHidden(slide)) return Object.freeze([])
  const result: InheritedElement[] = []
  const collect = (
    source: InheritedElement['source'],
    part: string,
    shapes: readonly ppt.SlideShapeData[]
  ) => {
    // Master and layout IDs are scoped to their own parts, never to the slide.
    const parents = parentsOf(shapes)
    for (const shape of shapes) {
      const kind = ppt.getShapeKind(shape)
      if (kind === 'group' || ppt.isShapeHidden(shape)) continue
      const text = kind === 'shape' ? ppt.getShapeText(shape).trim() : undefined
      result.push(
        Object.freeze({
          source,
          id: part + '#' + ppt.getShapeId(shape),
          kind,
          bounds: pageBounds(file, slide, shape, parents),
          ...(text ? { text } : {})
        })
      )
    }
  }
  const master = ppt.getSlideMasterPartName(layout)
  if (master && !ppt.isSlideLayoutBackgroundGraphicsHidden(layout))
    collect('master', master, ppt.getSlideMasterShapes(file, layout))
  collect('layout', ppt.getSlideLayoutPartName(layout), ppt.getSlideLayoutShapes(file, layout))
  return Object.freeze(result)
}

export function pageBounds(
  file: ppt.PresentationData,
  slide: ppt.SlideData,
  shape: ppt.SlideShapeData,
  parents = groupParents(slide)
): Bounds | null {
  const box = ppt.getShapeBoundsResolved(file, shape)
  if (!box) return null
  const corners = [box.x, box.x + box.w].flatMap((x) =>
    [box.y, box.y + box.h].map((y) => ({ x, y }))
  )
  rotate(corners, box, shape)
  let parent = parents.get(ppt.getShapeId(shape))
  const visited = new Set<number>()
  while (parent) {
    const id = ppt.getShapeId(parent)
    if (visited.has(id)) return null
    visited.add(id)
    const transform = ppt.getGroupTransform(parent)
    if (!transform || !transform.inner.w || !transform.inner.h) return null
    const { outer, inner } = transform
    for (const p of corners) {
      p.x = outer.x + ((p.x - inner.x) * outer.w) / inner.w
      p.y = outer.y + ((p.y - inner.y) * outer.h) / inner.h
    }
    rotate(corners, outer, parent)
    parent = parents.get(id)
  }
  const xs = corners.map((p) => p.x),
    ys = corners.map((p) => p.y)
  const left = Math.min(...xs),
    top = Math.min(...ys)
  return Object.freeze({
    x: points(left),
    y: points(top),
    width: points(Math.max(...xs) - left),
    height: points(Math.max(...ys) - top)
  })
}
