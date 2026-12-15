import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod/v4'
import { recordCreatedMedia } from '../ai/fileChanges/recordCreatedMedia'
import type { AiRunContext } from '../ai/types'
import { mediaBinaries, runMediaProcess } from './MediaProcess'
import { acquireMediaRender } from './RenderQueue'
import { ElectronDrawingHost } from './engine/ElectronDrawingHost'
import { parseDrawingArgs } from './engine/protocol'
import { failure } from './video/protocol'

let launcherDirectory: Promise<string> | undefined
const launcher = async () => {
  const bin = path.join(app.getPath('userData'), 'runtime', 'bin')
  await fs.mkdir(bin, { recursive: true })
  const windows = process.platform === 'win32'
  for (const kind of ['drawing', 'video']) {
    const file = path.join(bin, windows ? 'ncurator-' + kind + '.cmd' : 'ncurator-' + kind)
    const script = (
      windows
        ? '@echo off\r\nsetlocal\r\nset "ELECTRON_RUN_AS_NODE=1"\r\n"%NCURATOR_NODE%" "%NCURATOR_DRAWING_CLI%" %*\r\n'
        : '#!/bin/sh\nexport ELECTRON_RUN_AS_NODE=1\nexec "$NCURATOR_NODE" "$NCURATOR_DRAWING_CLI" "$@"\n'
    ).replace('NCURATOR_DRAWING_CLI', 'NCURATOR_' + kind.toUpperCase() + '_CLI')
    if ((await fs.readFile(file, 'utf8').catch(() => '')) !== script) {
      const staging = file + '.' + randomUUID()
      await fs.writeFile(staging, script, { mode: 0o755 })
      await fs.rename(staging, file)
    }
  }
  return bin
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
      await recordCreatedMedia(ctx, out, movie ? 'video' : 'image', await fs.readFile(out))
    }
    return result
  } finally {
    host.close()
    release()
    if (operation === 'render') await fs.rm(temp, { force: true })
  }
}

// Each terminal command owns its capability until the PTY reports completion,
// including commands that outlive terminal_run's initial wait.
export async function openMediaCommands(ctx: AiRunContext) {
  launcherDirectory ??= launcher().catch((error) => {
    launcherDirectory = undefined
    throw error
  })
  const bin = await launcherDirectory
  const cli = path.join(app.getAppPath(), 'out', 'main', 'drawingCli.js')
  const route = '/' + randomUUID()
  const server = createServer(async (req, res) => {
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
  const key = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH'
  // Keep installed commands first and make bundled media utilities available on clean systems.
  const { ffmpeg, ffprobe } = mediaBinaries()
  const searchPath = [bin, process.env[key], path.dirname(ffmpeg), path.dirname(ffprobe)]
  return {
    environment: {
      [key]: searchPath.filter(Boolean).join(path.delimiter),
      NCURATOR_DRAWING_CLI: cli,
      NCURATOR_VIDEO_CLI: path.join(app.getAppPath(), 'out', 'main', 'videoCli.js'),
      NCURATOR_VIDEO_REQUEST: `http://127.0.0.1:${address.port}${route}/video`,
      NCURATOR_DRAWING_REQUEST: `http://127.0.0.1:${address.port}${route}`
    },
    close: () => {
      server.close()
      server.closeAllConnections()
    }
  }
}
