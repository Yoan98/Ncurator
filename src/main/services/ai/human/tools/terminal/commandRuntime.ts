import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import type { AiRunContext } from '../../../types'
import { documentEngines } from '../../../../documentEngines/commands'
import { terminalSearchPath } from './environment/TerminalEnvironment'
import { writeLauncher } from './launcher'

type DocumentHandler = ReturnType<
  typeof import('../../../../documentEngines/runtime/host').createDocumentHandler
>

// One loopback endpoint and one launcher directory per shell. Load handlers on the
// first real CLI request, including commands reached through scripts or stdin.
async function openCommands(
  initial: AiRunContext,
  cwd: string,
  documentCli?: string,
  appPath?: string,
  toolCallId?: string
) {
  let current = initial
  const browser = '/' + randomUUID()
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-commands-'))
  const bin = path.join(root, 'bin')
  const docs = '/' + randomUUID()
  const media = '/' + randomUUID()
  const videoCli = path.join(appPath ?? '', 'out/main/videoCli.js')
  const drawingCli = path.join(appPath ?? '', 'out/main/drawingCli.js')
  let documents: DocumentHandler | undefined
  let closed = false
  const server = createServer(async (req, res) => {
    // Capture authority before any await. A later bind only affects new work.
    const ctx = current
    const origin = toolCallId
    if (closed || req.method !== 'POST' || req.headers.origin) return void res.writeHead(404).end()
    try {
      if (appPath && req.url === browser && origin) {
        const { handleBrowserCommand } = await import('../../../../browser/engine/host')
        if (!closed && !res.destroyed) await handleBrowserCommand(ctx, origin, req, res)
        return
      }
      if (documentCli && req.url?.startsWith(docs + '/')) {
        if (!documents) {
          const { createDocumentHandler } = await import('../../../../documentEngines/runtime/host')
          if (closed || res.destroyed) return
          documents ??= createDocumentHandler(cwd, root, docs)
        }
        documents.handle(ctx, req, res)
        return
      }
      if (appPath && (req.url === media || req.url === media + '/video')) {
        const { handleMediaCommand } = await import('../../../../media/terminal')
        if (!closed && !res.destroyed)
          await handleMediaCommand(ctx, drawingCli, req.url !== media, req, res)
        return
      }
      res.writeHead(404).end()
    } catch (error) {
      if (!res.headersSent) res.writeHead(500)
      res.end(error instanceof Error ? error.message : String(error))
    }
  })
  function close() {
    if (closed) return
    closed = true
    server.close()
    server.closeAllConnections()
    void Promise.resolve(documents?.close())
      .then(() => fs.rm(root, { recursive: true, force: true, maxRetries: 3 }))
      .catch(console.error)
  }
  try {
    await fs.mkdir(bin)
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject)
      server.listen(0, '127.0.0.1', resolve)
    })
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('ENDPOINT_UNAVAILABLE')
    const base = 'http://127.0.0.1:' + address.port
    const paths = [bin, await terminalSearchPath()]
    const videoEndpoint = base + media + '/video'
    if (documentCli) {
      for (const engine of documentEngines)
        await writeLauncher(bin, engine, documentCli, base + docs)
    }
    if (appPath) {
      if (toolCallId)
        await writeLauncher(
          bin,
          'browser',
          path.join(appPath, 'out/main/browserCli.js'),
          base + browser
        )
      await writeLauncher(bin, 'drawing', drawingCli, base + media)
      await writeLauncher(bin, 'video', videoCli, videoEndpoint)
      // Failure to locate optional media binaries must not disable document commands.
      try {
        const { mediaBinaries } = await import('../../../../media/MediaProcess')
        const { ffmpeg, ffprobe } = mediaBinaries()
        paths.push(path.dirname(ffmpeg), path.dirname(ffprobe))
      } catch (error) {
        console.error('[MEDIA] Media binaries unavailable', error)
      }
    }
    return {
      bin,
      environment: { PATH: paths.filter(Boolean).join(path.delimiter) },
      videoCli,
      videoEndpoint,
      bind(ctx: AiRunContext, id?: string) {
        toolCallId = id
        current = ctx
      },
      close
    }
  } catch (error) {
    close()
    throw error
  }
}

export async function openCommandRuntime(ctx: AiRunContext, cwd: string, toolCallId: string) {
  if (!process.versions.electron && !ctx.resolveDocumentCli) return
  const appPath = process.versions.electron
    ? (await import('electron')).app.getAppPath()
    : undefined
  const cli = ctx.resolveDocumentCli
    ? await ctx.resolveDocumentCli().catch((error) => {
        console.error('[DOCUMENT]', error)
        return undefined
      })
    : appPath && path.join(appPath, 'out/main/documentCli.js')
  if (!cli && !appPath) return
  return openCommands(ctx, cwd, cli, appPath, toolCallId).catch((error) => {
    console.error('[TERMINAL] Engine integration unavailable', error)
    return undefined
  })
}
export const openDocumentCommands = (ctx: AiRunContext, cwd: string, cli: string) =>
  openCommands(ctx, cwd, cli)
export const openMediaCommands = async (ctx: AiRunContext) =>
  openCommands(ctx, process.cwd(), undefined, (await import('electron')).app.getAppPath())
