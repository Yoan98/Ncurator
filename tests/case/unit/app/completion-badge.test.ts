import { EventEmitter } from 'node:events'
import type { BrowserWindow } from 'electron'
import { describe, expect, it, vi } from 'vitest'
import { CompletionBadge } from '../../../../src/main/services/app/CompletionBadge'

vi.mock('electron', () => ({
  app: {},
  nativeImage: { createFromBuffer: (png: Buffer) => png }
}))

function testWindow() {
  return Object.assign(new EventEmitter(), {
    isDestroyed: () => false,
    setOverlayIcon: vi.fn<(icon: Buffer | null, description: string) => void>()
  })
}

describe.runIf(process.platform === 'win32')('Windows completion badge', () => {
  it('overlays the taskbar, reapplies on show and clears when read', async () => {
    const win = testWindow()
    const badge = new CompletionBadge(() => win as unknown as BrowserWindow)
    await badge.update(1)
    await badge.update(1)
    expect(win.setOverlayIcon).toHaveBeenCalledTimes(1)
    const [icon, description] = win.setOverlayIcon.mock.calls[0]
    expect(icon?.subarray(1, 4).toString()).toBe('PNG')
    expect(description).toContain('1')
    win.emit('show')
    await vi.waitFor(() => expect(win.setOverlayIcon).toHaveBeenCalledTimes(2))
    await badge.update(0)
    win.emit('show')
    expect(win.setOverlayIcon).toHaveBeenLastCalledWith(null, '')
  })

  it('does not restore a stale count while the canvas module loads', async () => {
    const win = testWindow()
    const badge = new CompletionBadge(() => win as unknown as BrowserWindow)
    await Promise.all([badge.update(3), badge.update(0)])
    expect(win.setOverlayIcon.mock.calls).toEqual([[null, '']])
  })

  it('caps only the visual count and handles a replacement window', async () => {
    const original = testWindow()
    let active = original
    const badge = new CompletionBadge(() => active as unknown as BrowserWindow)
    await badge.update(99)
    await badge.update(100)
    const [[twoDigits], [capped]] = original.setOverlayIcon.mock.calls
    expect(twoDigits).not.toEqual(capped)
    active = testWindow()
    await badge.update(100)
    await badge.update(123)
    expect(active.setOverlayIcon).toHaveBeenCalledTimes(2)
    expect(active.setOverlayIcon).toHaveBeenLastCalledWith(capped, expect.stringContaining('123'))
    expect(original.listenerCount('show')).toBe(0)
  })
})
