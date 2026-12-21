import { Path2D } from '@napi-rs/canvas'
import type { GeomCommand, CustomGeometryInput } from '@office-kit/pptx'
import { DocumentError } from '../runtime/file'
import { dimension } from './geometry'

// Skia resolves relative coordinates, shorthand and arcs. Only normalized
// move, line and Bézier commands enter DrawingML. No image is rasterized.
export function vectorPath(source: string) {
  if (typeof source !== 'string' || !source.trim()) throw new DocumentError('INVALID_PATH')
  const path = new Path2D(source)
  const [left, top, right, bottom] = path.computeTightBounds()
  const width = right - left,
    height = bottom - top
  const commands: GeomCommand[] = []
  const parts = path.toSVGString().match(/[MLQCZ]|[-+]?(?:\d+\.?\d*|\.\d+)(?:[Ee][-+]?\d+)?/g) ?? []
  if (parts[0] !== 'M' || width <= 0 || height <= 0) throw new DocumentError('INVALID_PATH')
  let i = 0
  const point = () => ({
    x: dimension(Number(parts[i++]) - left),
    y: dimension(Number(parts[i++]) - top)
  })
  while (i < parts.length) {
    switch (parts[i++]) {
      case 'M':
        commands.push({ kind: 'moveTo', pt: point() })
        break
      case 'L':
        commands.push({ kind: 'lnTo', pt: point() })
        break
      case 'Q':
        commands.push({ kind: 'quadBezTo', pts: [point(), point()] })
        break
      case 'C':
        commands.push({ kind: 'cubicBezTo', pts: [point(), point(), point()] })
        break
      case 'Z':
        commands.push({ kind: 'close' })
        break
      default:
        throw new DocumentError('INVALID_PATH')
    }
  }
  const geometry: CustomGeometryInput = {
    paths: [{ w: dimension(width, true), h: dimension(height, true), commands }]
  }
  return { width, height, geometry }
}
