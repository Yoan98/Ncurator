import { app, nativeImage, type BrowserWindow } from 'electron'
import { mainText } from './i18n'

type BadgeState = { window: BrowserWindow; count: number }

export class CompletionBadge {
  private current?: BadgeState

  constructor(private readonly getWindow: () => BrowserWindow | undefined) {}

  // A hidden window can receive its first count before Windows creates its taskbar button.
  private readonly reapply = (): void => {
    const state = this.current
    if (state?.count) void this.apply(state)
  }

  async update(count: number): Promise<void> {
    const win = this.getWindow()
    if (!win || win.isDestroyed()) return
    const previous = this.current
    if (previous?.window === win && previous.count === count) return
    if (process.platform === 'win32' && previous?.window !== win) {
      previous?.window.off('show', this.reapply)
      win.off('show', this.reapply).on('show', this.reapply)
    }
    this.current = { window: win, count }
    await this.apply(this.current)
  }

  private async apply(state: BadgeState): Promise<void> {
    const { window: win, count } = state
    try {
      if (process.platform === 'darwin') {
        app.setBadgeCount(count)
        return
      }
      if (process.platform !== 'win32' || win.isDestroyed()) return
      if (!count) {
        win.setOverlayIcon(null, '')
        return
      }
      const { createCanvas } = await import('@napi-rs/canvas')
      if (this.current !== state || win.isDestroyed() || win !== this.getWindow()) return
      const canvas = createCanvas(64, 64)
      const ctx = canvas.getContext('2d')
      ctx.beginPath()
      ctx.arc(32, 32, 30.5, 0, Math.PI * 2)
      ctx.fillStyle = '#202027'
      ctx.fill()
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 3
      ctx.stroke()
      ctx.font =
        'bold ' + (count < 10 ? '45' : count <= 99 ? '37' : '30') + 'px "Segoe UI", sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#fff'
      ctx.fillText(count > 99 ? '99+' : String(count), 32, 32, 53)
      win.setOverlayIcon(
        nativeImage.createFromBuffer(canvas.toBuffer('image/png')),
        mainText('unreadPartners', { total: String(count) })
      )
    } catch (error) {
      if (this.current === state) this.current = undefined
      console.warn('[completion-badge]', error)
    }
  }
}
