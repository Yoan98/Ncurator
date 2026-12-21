import * as ppt from '@office-kit/pptx'
import { measureRendered, measureShape, renderedGroups } from './layout'
import { groupParents, inheritedElements, pageBounds, points } from './geometry'
import type { Bounds, InheritedElement, LayoutIssue, OverlapIssue, TextMeasurement } from './index'

type Finding = Omit<LayoutIssue, 'origin' | 'ref'> | Omit<OverlapIssue, 'origin' | 'ref'>

function intersection(a: Bounds, b: Bounds) {
  const x = Math.max(a.x, b.x),
    y = Math.max(a.y, b.y)
  const width = Math.min(a.x + a.width, b.x + b.width) - x
  const height = Math.min(a.y + a.height, b.y + b.height) - y
  return width > 0 && height > 0 ? { x, y, width, height } : null
}
type Scan = { overflows: Map<string, Finding>; unchecked: Set<string> }

export function scan(data: ppt.PresentationData, selection?: string): Scan {
  const [part, target] = selection?.split('#') ?? []
  const overflows = new Map<string, Finding>()
  const unchecked = new Set<string>()
  const size = ppt.getSlideSize(data)
  const width = size ? points(size.width) : 0,
    height = size ? points(size.height) : 0
  for (const slide of ppt.getSlides(data)) {
    const name = ppt.getSlidePartName(slide)
    if (part && name !== part) continue
    const parents = groupParents(slide)
    let decorations: readonly InheritedElement[] = []
    try {
      decorations = inheritedElements(data, slide)
      if (decorations.some((item) => !item.bounds)) unchecked.add(name + ':inherited')
    } catch {
      unchecked.add(name + ':inherited')
    }
    let groups: ReturnType<typeof renderedGroups> | undefined
    try {
      groups = renderedGroups(data, slide)
    } catch {
      unchecked.add(name)
    }
    const shapes = ppt.getSlideShapes(slide)
    for (const [index, shape] of shapes.entries()) {
      const shapeId = ppt.getShapeId(shape)
      if (target && Number(target) !== shapeId) continue
      const id = name + '#' + shapeId
      const box = pageBounds(data, slide, shape, parents)
      if (size && box) {
        const overflow = {
          left: Math.max(0, -box.x),
          top: Math.max(0, -box.y),
          right: Math.max(0, box.x + box.width - width),
          bottom: Math.max(0, box.y + box.height - height)
        }
        // Ignore only floating point noise from rotating and converting EMUs.
        if (Object.values(overflow).some((v) => v > 1e-6)) {
          overflows.set(id + ':bounds', {
            code: 'OUTSIDE_CANVAS',
            id,
            severity: 'warning',
            lines: null,
            overflow,
            approximate: false
          })
        }
      } else unchecked.add(id + ':bounds')
      if (
        box &&
        size &&
        !ppt.isShapeHidden(shape) &&
        (ppt.isTableShape(shape) ||
          (ppt.getShapeKind(shape) === 'shape' && ppt.getShapeText(shape).trim()))
      ) {
        const candidates: OverlapIssue['related'][] = [...decorations]
        if (ppt.isTableShape(shape)) {
          // Inspect only objects painted above the table. Do not flag a
          // backdrop underneath it or fine rules used to style cell edges.
          for (const next of shapes.slice(index + 1)) {
            const kind = ppt.getShapeKind(next)
            if (
              ppt.isShapeHidden(next) ||
              !(
                kind === 'picture' ||
                (kind === 'shape' && (ppt.getShapeFillColor(next) || ppt.getShapeText(next).trim()))
              )
            )
              continue
            const bounds = pageBounds(data, slide, next, parents)
            if (!bounds || Math.min(bounds.width, bounds.height) < 3) continue
            candidates.push({
              source: 'slide',
              kind,
              id: name + '#' + ppt.getShapeId(next),
              bounds
            })
          }
        }
        for (const related of candidates) {
          const b = related.bounds
          // Only flag substantial intersections with localised pictures or
          // text. A large image is commonly the slide's backdrop.
          if (
            !b ||
            (related.source !== 'slide' &&
              ((!related.text && related.kind !== 'picture') ||
                b.width * b.height > (width * height) / 4))
          )
            continue
          const area = intersection(box, b)
          if (
            !area ||
            area.width * area.height < 0.15 * Math.min(box.width * box.height, b.width * b.height)
          )
            continue
          overflows.set(id + ':overlap:' + related.id, {
            code: 'POSSIBLE_OVERLAP',
            id,
            related,
            intersection: area,
            approximate: true,
            severity: 'warning'
          })
        }
      }
      if (!groups) continue
      const group = groups.get(shapeId)
      const record = (result: TextMeasurement, row?: number, column?: number) => {
        const key = row ? id + ':' + row + ',' + column : id
        if (result.fits === null) unchecked.add(key)
        if (result.fits !== false || !result.overflow) return
        overflows.set(key, {
          code: 'TEXT_OVERFLOW',
          id,
          row,
          column,
          severity: 'warning',
          lines: result.lines,
          overflow: result.overflow,
          approximate: result.approximate
        })
      }
      if (ppt.isTableShape(shape)) {
        if (!group) {
          unchecked.add(id)
          continue
        }
        for (const cell of Array.from(group.getElementsByTagName('g'))) {
          const coordinate = cell.getAttribute('data-pptx-cell')
          if (!coordinate || !cell.textContent?.trim()) continue
          const [row, column] = coordinate.split(',').map(Number)
          record(measureRendered(cell, null, true), row + 1, column + 1)
        }
      } else if (ppt.getShapeKind(shape) === 'shape' && ppt.getShapeText(shape).trim()) {
        record(measureShape(data, shape, group))
      }
    }
  }
  return { overflows, unchecked }
}

// Keep only the identity and outcome of each check. A removed slide's part
// name may be reused, so an object created later must never inherit its issues.
export async function baseline(read: () => Promise<Buffer | null>) {
  const bytes = await read()
  if (!bytes) return null
  const { overflows, unchecked } = scan(await ppt.loadPresentation(bytes))
  return { existing: new Set(overflows.keys()), unchecked }
}
