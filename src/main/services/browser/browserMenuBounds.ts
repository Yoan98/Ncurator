import type { Rectangle } from 'electron'
import { BROWSER_MENU_INSET, BROWSER_MENU_WIDTH } from '../../../shared/browserActions'

// Zoom row with margins, plus the menu padding, border and shadow on both sides.
const MENU_CHROME_HEIGHT = 42 + 2 * 4 + 2 * (6 + 1 + BROWSER_MENU_INSET)

function fit(
  start: number,
  size: number,
  parentStart: number,
  parentSize: number,
  screenStart: number,
  screenSize: number
): number {
  const lower = Math.max(parentStart, screenStart)
  const upper = Math.min(parentStart + parentSize, screenStart + screenSize) - size
  if (lower <= upper) return Math.min(Math.max(lower, start), upper)
  // If the visible sliver of the parent is too small, keep actions accessible on screen.
  return Math.max(screenStart, Math.min(start, screenStart + screenSize - size))
}

export function browserMenuBounds(
  parent: Rectangle,
  workArea: Rectangle,
  left: number,
  top: number,
  zoom: number,
  showImport = false
): Rectangle {
  const width = Math.ceil(BROWSER_MENU_WIDTH * zoom)
  const rows = showImport ? 3 : 2
  const height = Math.ceil((MENU_CHROME_HEIGHT + rows * 32) * zoom)
  return {
    width,
    height,
    x: fit(
      parent.x + Math.round(left * zoom),
      width,
      parent.x,
      parent.width,
      workArea.x,
      workArea.width
    ),
    y: fit(
      parent.y + Math.round(top * zoom),
      height,
      parent.y,
      parent.height,
      workArea.y,
      workArea.height
    )
  }
}
