import type { PDFPage, Rect } from 'mupdf'
import type { PdfBox, PdfReviewRegion } from '../../../../../shared/pdfReview'
import { backend } from '../../../documentEngines/pdf/native'

const clamp = (value: number) => Math.max(0, Math.min(value, 1))
export function relative([x0, y0, x1, y1]: Rect, [x, y, right, bottom]: Rect): PdfBox {
  const left = clamp((x0 - x) / (right - x))
  const top = clamp((y0 - y) / (bottom - y))
  return {
    x: left,
    y: top,
    width: clamp((x1 - x) / (right - x)) - left,
    height: clamp((y1 - y) / (bottom - y)) - top
  }
}

export function details(page: PDFPage) {
  const bounds = page.getBounds()
  return [
    ...page.getWidgets().map((w) => ({
      kind: 'field' as const,
      name: w.getName(),
      box: relative(w.getBounds(), bounds),
      value: w.isPassword() ? '••••' : w.getValue()
    })),
    ...page.getLinks().map((l) => ({
      kind: 'link' as const,
      name: '',
      box: relative(l.getBounds(), bounds),
      value: l.getURI()
    })),
    ...page.getAnnotations().map((a) => ({
      kind: 'annotation' as const,
      name: a.getType(),
      box: relative(a.getBounds(), bounds),
      value: a.getContents()
    }))
  ]
}

export function detailChanges(a: ReturnType<typeof details>, b: ReturnType<typeof details>) {
  const result: PdfReviewRegion[] = []
  const remaining = new Set(b)
  for (const old of a) {
    const candidates = [...remaining].filter((d) => d.kind === old.kind && d.name === old.name)
    const next =
      candidates.find((d) => JSON.stringify(d.box) === JSON.stringify(old.box)) ??
      candidates.find((d) => d.value === old.value) ??
      candidates[0]
    if (next) remaining.delete(next)
    if (JSON.stringify(old) === JSON.stringify(next)) continue
    result.push({
      kind: old.kind,
      name: old.name,
      before: old.box,
      after: next?.box,
      from: old.value,
      to: next?.value
    })
  }
  for (const next of remaining)
    result.push({ kind: next.kind, name: next.name, after: next.box, to: next.value })
  return result
}

const overlaps = (a: PdfBox, b: PdfBox) =>
  a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y

// Collect different pixels in small tiles, then group adjacent runs. Cost is
// bounded by the rendered image even for noisy scans or full-page redraws.
function groupPixels(a: Uint8ClampedArray, b: Uint8ClampedArray, w: number, h: number) {
  const tile = 8,
    cols = Math.ceil(w / tile),
    rows = Math.ceil(h / tile)
  const grid = new Uint8Array(cols * rows)
  for (let y = 0; y < h; y++) {
    const row = Math.floor(y / tile) * cols
    for (let x = 0, i = y * w * 3; x < w; x++, i += 3)
      if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2])
        grid[row + Math.floor(x / tile)] = 1
  }
  const boxes: PdfBox[] = []
  for (let i = 0; i < grid.length; i++) {
    if (!grid[i]) continue
    const queue = [i]
    grid[i] = 0
    let l = cols,
      r = 0,
      t = rows,
      d = 0
    while (queue.length) {
      const p = queue.pop()!,
        x = p % cols,
        y = Math.floor(p / cols)
      l = Math.min(l, x)
      r = Math.max(r, x)
      t = Math.min(t, y)
      d = Math.max(d, y)
      for (let j = Math.max(0, y - 1); j <= Math.min(rows - 1, y + 1); j++)
        for (let k = Math.max(0, x - 2); k <= Math.min(cols - 1, x + 2); k++) {
          const n = j * cols + k
          if (grid[n]) {
            grid[n] = 0
            queue.push(n)
          }
        }
    }
    boxes.push(relative([l * tile, t * tile, (r + 1) * tile, (d + 1) * tile], [0, 0, w, h]))
  }
  return boxes
}

function words(page: PDFPage, boxes: PdfBox[]) {
  const bounds = page.getBounds()
  const content = page.toStructuredText('')
  const runs = boxes.map(() => [] as string[])
  try {
    content.walk({
      onChar(c, _origin, _font, _size, q) {
        const x = [q[0], q[2], q[4], q[6]],
          y = [q[1], q[3], q[5], q[7]]
        const box = relative(
          [Math.min(...x), Math.min(...y), Math.max(...x), Math.max(...y)],
          bounds
        )
        for (const [index, area] of boxes.entries()) if (overlaps(box, area)) runs[index].push(c)
      }
    })
    return runs.map((run) => run.join('').trim())
  } finally {
    content.destroy()
  }
}

export function drawPage(page: PDFPage, limit = 1800) {
  const [x, y, r, b] = page.getBounds()
  const lib = backend()
  const scale = Math.min(2, limit / Math.max(r - x, b - y))
  return page.toPixmap(lib.Matrix.scale(scale, scale), lib.ColorSpace.DeviceRGB, false, true)
}

export function visualChanges(a: PDFPage, b: PDFPage, semantic: PdfReviewRegion[]) {
  const left = drawPage(a)
  try {
    const right = drawPage(b)
    try {
      const boxes = groupPixels(
        left.getPixels(),
        right.getPixels(),
        left.getWidth(),
        left.getHeight()
      ).filter(
        (area) =>
          !semantic.some((d) =>
            [d.before, d.after].some(
              (box) =>
                box &&
                overlaps(area, box) &&
                area.width <= box.width + 0.03 &&
                area.height <= box.height + 0.03
            )
          )
      )
      if (boxes.length > 160) return [{ kind: 'page' as const }]
      const from = words(a, boxes),
        to = words(b, boxes)
      return boxes.map(
        (box, i): PdfReviewRegion =>
          from[i] !== to[i]
            ? { kind: 'text', before: box, after: box, from: from[i], to: to[i] }
            : { kind: 'visual', before: box, after: box }
      )
    } finally {
      right.destroy()
    }
  } finally {
    left.destroy()
  }
}
