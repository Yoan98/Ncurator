import { BrowserWindow, app } from 'electron'
import { randomUUID } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { brotliDecompress } from 'node:zlib'
import { promisify } from 'node:util'
import path from 'node:path'
import { ensurePartnerAssetBucket } from '../../assets/WorkspaceAssetService'

const decompress = promisify(brotliDecompress)
const origin = 'https://document.invalid'
const content = `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="/style.css">
<style>*::-webkit-scrollbar{display:none}*{caret-color:transparent!important}[data-v2-local-selection-caret],.ts-caret{display:none!important}body{margin:0;background:white} .superdoc-page{box-shadow:none!important}</style>
</head><body><div id="document"></div><script type="module">
window.ready = (async()=>{
 const {SuperDoc}=await import('/editor.js')
 const bytes=await (await fetch('/source')).arrayBuffer()
 await new Promise((resolve,reject)=>{
   window.editor=new SuperDoc({
     selector:document.getElementById('document'),
     document:new File([bytes],'input.docx'),
     documentMode:'viewing',
     ui:{toolbar:false,comments:{panel:false,highlights:false},loading:false,search:false},
     telemetry:{enabled:false},
     layoutEngineOptions:{virtualization:{enabled:false}},
     onContentError:()=>reject(Error('INVALID_DOCUMENT')),
     onReady:resolve
   })
 })
 await window.editor.activeEditor?.doc?.info({})
 await document.fonts.ready
 await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
 const pages=[...document.querySelectorAll('.superdoc-page')]
 window.showPage=async index=>{
   const page=pages[index]
   document.activeElement?.blur()
   window.getSelection()?.removeAllRanges()
   page.scrollIntoView({block:'center',inline:'center'})
   await Promise.all([...page.querySelectorAll('img')].map(img=>img.decode().catch(()=>null)))
   await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)))
   const r=page.getBoundingClientRect()
   return {x:Math.floor(r.left),y:Math.floor(r.top),width:Math.ceil(r.width),height:Math.ceil(r.height)}
 }
 return pages.map(p=>({width:p.offsetWidth,height:p.offsetHeight}))
})()
</script></body></html>`

// A dedicated session can fetch only this document and the bundled editor.
// No preload, file access, existing browser profile or user tabs are shared.
export async function renderWord(
  bytes: Buffer,
  partnerId: string,
  page: number | undefined,
  signal: AbortSignal
) {
  if (!app?.isReady()) throw Error('RENDERER_UNAVAILABLE')
  const dir = path.join(
    app.getAppPath(),
    process.env.ELECTRON_RENDERER_URL && !app.isPackaged ? 'src/renderer/public' : 'out/renderer',
    'superdoc'
  )
  const win = new BrowserWindow({
    show: false,
    frame: false,
    skipTaskbar: true,
    focusable: false,
    width: 1300,
    height: 1500,
    webPreferences: {
      partition: 'word-' + randomUUID(),
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false
    }
  })
  const web = win.webContents
  const session = web.session
  const close = () => {
    if (!win.isDestroyed()) win.destroy()
  }
  const timeout = AbortSignal.timeout(60_000)
  const stop = AbortSignal.any([signal, timeout])
  const interrupted = Promise.withResolvers<never>()
  const stopRender = () => {
    interrupted.reject(Error(signal.aborted ? 'CANCELLED' : 'RENDER_TIMEOUT'))
    close()
  }
  stop.addEventListener('abort', stopRender, { once: true })
  try {
    stop.throwIfAborted()
    web.setWindowOpenHandler(() => ({ action: 'deny' }))
    web.on('will-navigate', (event) => event.preventDefault())
    session.setPermissionRequestHandler((_wc, _p, done) => done(false))
    session.webRequest.onBeforeRequest((req, done) =>
      done({ cancel: !req.url.startsWith(origin + '/') && !/^(?:data|blob):/.test(req.url) })
    )
    session.protocol.handle('https', async (req) => {
      const url = new URL(req.url)
      if (url.origin !== origin) return new Response(null, { status: 403 })
      if (url.pathname === '/')
        return new Response(content, { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
      if (url.pathname === '/source') return new Response(new Uint8Array(bytes))
      if (url.pathname === '/style.css')
        return new Response(await fs.readFile(path.join(dir, 'style.css'), 'utf8'), {
          headers: { 'Content-Type': 'text/css' }
        })
      if (!/^\/(?:editor|assets\/[a-zA-Z0-9_.-]+)\.js$/.test(url.pathname))
        return new Response(null, { status: 404 })
      const raw = await fs.readFile(path.join(dir, url.pathname.slice(1) + '.br'))
      return new Response(new Uint8Array(await decompress(raw)), {
        headers: { 'Content-Type': 'application/javascript' }
      })
    })
    await Promise.race([win.loadURL(origin + '/'), interrupted.promise])
    const sizes: { width: number; height: number }[] = await Promise.race([
      web.executeJavaScript('window.ready'),
      interrupted.promise
    ])
    if (!sizes?.length) throw Error('LAYOUT_UNAVAILABLE')
    if (page !== undefined && (!Number.isInteger(page) || page < 1 || page > sizes.length))
      throw Error('INVALID_INDEX')
    const directory = await ensurePartnerAssetBucket(partnerId, 'document-preview-' + randomUUID())
    const images: { path: string; index: number; width: number; height: number }[] = []
    for (const [i, size] of sizes.entries()) {
      if (page !== undefined && i + 1 !== page) continue
      stop.throwIfAborted()
      if (!size.width || !size.height || Math.max(size.width, size.height) > 4096)
        throw Error('UNSUPPORTED_PAGE_SIZE')
      if (size.width + 100 > 1300 || size.height + 100 > 1500)
        win.setContentSize(Math.max(1300, size.width + 100), Math.max(1500, size.height + 100))
      const rect: Electron.Rectangle = await Promise.race([
        web.executeJavaScript('window.showPage(' + i + ')'),
        interrupted.promise
      ])
      if (rect.x < 0 || rect.y < 0) throw Error('PAGE_CLIPPED')
      const result = await Promise.race([
        web.capturePage(rect, { stayHidden: true, stayAwake: true }),
        interrupted.promise
      ])
      if (result.isEmpty()) throw Error('LAYOUT_UNAVAILABLE')
      const file = path.join(directory, randomUUID() + '.png')
      const png = result.toPNG()
      await fs.writeFile(file, png, { flag: 'wx' })
      images.push({
        index: i + 1,
        path: file,
        width: png.readUInt32BE(16),
        height: png.readUInt32BE(20)
      })
    }
    return { renderer: 'SuperDoc', pages: sizes.length, images }
  } finally {
    stop.removeEventListener('abort', stopRender)
    session.setPermissionRequestHandler(null)
    session.protocol.unhandle('https')
    session.webRequest.onBeforeRequest(null)
    close()
  }
}
