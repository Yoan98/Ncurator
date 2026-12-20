import os from 'node:os'
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod/v4'
import { terminalSearchPath } from '../ai/human/tools/terminal/environment/TerminalEnvironment'
import { recordCreatedMedia } from '../ai/fileChanges/recordCreatedMedia'
import type { AiRunContext } from '../ai/types'
import { mediaBinaries, runMediaProcess } from './MediaProcess'
import { acquireMediaRender } from './RenderQueue'
import { ElectronDrawingHost } from './engine/ElectronDrawingHost'
import { parseDrawingArgs } from './engine/protocol'
import { failure } from './video/protocol'

// Each command has its own endpoint. Only an explicit invocation of a bundled launcher
// passes the corresponding request variable to the CLI, never to arbitrary child programs.
const writeLauncher = async (bin: string, kind: 'drawing' | 'video', cli: string, url: string) => {
  const key = 'NCURATOR_' + kind.toUpperCase() + '_REQUEST'
  const windows = process.platform === 'win32'
  const file = path.join(bin, 'ncurator-' + kind + (windows ? '.cmd' : ''))
  const quote = (value: string) =>
    windows ? '"' + value.replaceAll('%', '%%') + '"' : "'" + value.replaceAll("'", "'\\''") + "'"
  const command = quote(process.execPath) + ' ' + quote(cli)
  const script = windows
    ? [
        '@echo off',
        'setlocal DisableDelayedExpansion',
        'set "ELECTRON_RUN_AS_NODE=1"',
        'set "' + key + '=' + url + '"',
        command + ' %*',
        ''
      ].join('\r\n')
    : [
        '#!/bin/sh',
        'export ELECTRON_RUN_AS_NODE=1',
        'export ' + key + '=' + quote(url),
        'exec ' + command + ' "$@"',
        ''
      ].join('\n')
  await fs.writeFile(file, script, { mode: 0o700 })
}

const execute = async (ctx: AiRunContext, cli: string, argv: string[], signal: AbortSignal) => {
  const { operation, out, media, movie } = parseDrawingArgs(argv)
  const release = await acquireMediaRender(signal)
  const host = new ElectronDrawingHost()
  const temp = path.join(path.dirname(out), `.${randomUUID()}.part${path.extname(out)}`)
  try {
    signal.throwIfAborted()
    const env = media ? {} : await host.open()
    signal.throwIfAborted()
    const result = await runMediaProcess(process.execPath, [cli, ...argv], signal, {
      ...process.env,
      ...env,
      ELECTRON_RUN_AS_NODE: '1',
      NCURATOR_DRAWING_TEMP: temp
    })
    if (operation === 'render') {
      signal.throwIfAborted()
      await recordCreatedMedia(ctx, out, movie ? 'video' : 'image')
    }
    return result
  } finally {
    host.close()
    release()
    if (operation === 'render') await fs.rm(temp, { force: true })
  }
}

// Keep the endpoint stable for the life of the process. Each request captures
// the authorized run at admission, even if the shell changes hands later.
export async function openMediaCommands(initial: AiRunContext) {
  let current=initial
  const searchPath = await terminalSearchPath()
  const videoCli = path.join(app.getAppPath(), 'out', 'main', 'videoCli.js')
  const cli = path.join(app.getAppPath(), 'out', 'main', 'drawingCli.js')
  const route = '/' + randomUUID()
  const server = createServer(async (req, res) => {
    const ctx = current
    const video = req.url === route + '/video'
    if (req.method !== 'POST' || (!video && req.url !== route) || req.headers.origin) {
      res.writeHead(404).end()
      return
    }
    const controller = new AbortController()
    res.on('close', () => controller.abort())
    try {
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) {
        body += String(chunk)
        if (body.length > 65536) throw Error('Media arguments too large')
      }
      const signal = ctx.abortSignal
        ? AbortSignal.any([controller.signal, ctx.abortSignal])
        : controller.signal
      if (video) {
        const { argv, cwd } = z
          .strictObject({
            argv: z.array(z.string()),
            cwd: z.string().refine((s) => path.isAbsolute(s))
          })
          .parse(JSON.parse(body))
        const { executeVideoCommand } = await import('./video/VideoEditingService')
        let last = Date.now()
        const progress = (message: string) => {
          if (Date.now() - last < 5000 || signal.aborted) return
          last = Date.now()
          res.write(JSON.stringify({ progress: message }) + '\n')
        }
        const result = await executeVideoCommand(
          { ...ctx, abortSignal: signal },
          argv,
          cwd,
          progress
        )
        res.end(JSON.stringify(result) + '\n')
      } else {
        const args = z.array(z.string()).parse(JSON.parse(body))
        res.end(await execute(ctx, cli, args, signal))
      }
    } catch (error) {
      if (res.destroyed) return
      if (!res.headersSent) res.writeHead(400)
      res.end(
        video
          ? JSON.stringify(failure(error)) + '\n'
          : error instanceof Error
            ? error.message
            : String(error)
      )
    }
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', resolve)
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw Error('Media endpoint unavailable')
  const endpoint = 'http://127.0.0.1:' + address.port + route
  let bin: string | undefined
  const close = () => {
    server.close()
    server.closeAllConnections()
    if (bin) void fs.rm(bin, { recursive: true, force: true }).catch(console.error)
  }
  try {
    const { ffmpeg, ffprobe } = mediaBinaries()
    bin = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-media-bin-'))
    await writeLauncher(bin, 'drawing', cli, endpoint)
    await writeLauncher(bin, 'video', videoCli, endpoint + '/video')
    const paths = [bin, searchPath, path.dirname(ffmpeg), path.dirname(ffprobe)]
    return {
      bind: (ctx: AiRunContext) => {
        current = ctx
      },
      environment: { PATH: paths.filter(Boolean).join(path.delimiter) },
      videoCli,
      videoEndpoint: endpoint + '/video',
      close
    }
  } catch (error) {
    close()
    throw error
  }
}
