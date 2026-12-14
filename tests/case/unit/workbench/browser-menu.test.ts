import { describe, expect, it } from 'vitest'
import { browserMenuBounds } from '../../../../src/main/services/browser/browserMenuBounds'
import {
  BROWSER_MENU_INSET,
  browserMenuCommand,
  browserMenuPosition
} from '../../../../src/shared/browserActions'

describe('browser menu commands', () => {
  it('keeps stale import and unknown commands out of the clear path', () => {
    expect(browserMenuCommand('a', 'a', 'import')).toBe('import')
    expect(browserMenuCommand('a', 'a', 'other')).toBeNull()
    expect(browserMenuCommand('a', 'b', 'clear')).toBeNull()
    expect(browserMenuCommand('a', 'a', 'find')).toBe('find')
    expect(browserMenuCommand('a', 'a', 'clear')).toBe('clear')
  })
})

describe('browser menu position', () => {
  const area = { x: -1800, y: 24, width: 1800, height: 1020 }
  const parent = { x: -1680, y: 50, width: 1450, height: 840 }
  it.each([0.8, 1, 1.25, 1.5])(
    'aligns to the trigger at zoom %s on a secondary display',
    (zoom) => {
      const right = parent.width / zoom - 9
      const offset = browserMenuPosition({ right, bottom: 96 }, false)
      const box = browserMenuBounds(parent, area, offset.x, offset.y, zoom)
      expect(
        Math.abs(box.x + box.width - BROWSER_MENU_INSET * zoom - (parent.x + right * zoom))
      ).toBeLessThanOrEqual(1)
      expect(box.y).toBe(parent.y + Math.round(92 * zoom))
      expect(box.x + box.width).toBeLessThanOrEqual(parent.x + parent.width)
    }
  )
  it('aligns with a 286 DIP native menu left running during renderer hot reload', () => {
    const button = { right: 886, bottom: 111 }
    const offset = browserMenuPosition(button, true)
    expect(offset.x + 286 - 8).toBe(button.right)
    expect(offset.x + 286).toBeLessThanOrEqual(896)
    expect(offset.y + 8).toBe(button.bottom + 4)
  })
  it('reserves the import row only when the entry is visible', () => {
    const hidden = browserMenuBounds(parent, area, 470, 80, 1.25)
    const visible = browserMenuBounds(parent, area, 470, 80, 1.25, true)
    expect(visible).toEqual({ ...hidden, height: hidden.height + 40 })
  })
  it('keeps the menu inside the app when there is spare space to its right', () => {
    const box = browserMenuBounds(parent, area, parent.width - 9, 80, 1)
    expect(box.x + box.width).toBe(parent.x + parent.width)
  })
  it('keeps all actions in the work area for a partially offscreen app', () => {
    const box = browserMenuBounds({ ...parent, x: -1320, y: 400 }, area, 1200, 710, 1)
    expect(box.x + box.width).toBe(0)
    expect(box.y + box.height).toBe(area.y + area.height)
  })
})
