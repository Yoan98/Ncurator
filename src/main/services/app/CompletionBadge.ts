import { app, nativeImage, type BrowserWindow } from 'electron'
import iconPath from '../../../../resources/icon.png?asset'

// setOverlayIcon has a fixed lower-right anchor. Compose the number into the app icon instead.
export class CompletionBadge {
  private current?: { window: BrowserWindow; count: number }
  private revision = 0
  constructor(private readonly getWindow: () => BrowserWindow | undefined) {}
  async update(count: number) {
    const win = this.getWindow()
    if (!win || win.isDestroyed() || (win === this.current?.window && this.current.count === count))
      return
    const revision = ++this.revision
    this.current = { window: win, count }
    try {
      if (process.platform === 'darwin') {
        app.setBadgeCount(count)
        return
      }
      if (process.platform !== 'win32') return
      if (!count) {
        win.setIcon(nativeImage.createFromPath(iconPath))
        return
      }
      const { createCanvas, loadImage } = await import('@napi-rs/canvas')
      const logo = await loadImage(iconPath)
      if (this.revision !== revision || win.isDestroyed()) return
      const canvas = createCanvas(128, 128)
      const ctx = canvas.getContext('2d')
      ctx.drawImage(logo, 0, 20, 114, 114)
      ctx.beginPath()
      ctx.arc(96, 32, 30, 0, Math.PI * 2)
      ctx.fillStyle = '#202027'
      ctx.fill()
      ctx.strokeStyle = '#fff'
      ctx.lineWidth = 4
      ctx.stroke()
      ctx.font =
        'bold ' + (count < 10 ? '45' : count <= 99 ? '37' : '30') + 'px "Segoe UI", sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillStyle = '#fff'
      ctx.fillText(count > 99 ? '99+' : String(count), 96, 32, 52)
      win.setIcon(nativeImage.createFromBuffer(canvas.toBuffer('image/png')))
    } catch (error) {
      this.current = undefined
      console.warn('[completion-badge]', error)
    }
  }
}
