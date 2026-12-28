import { randomUUID } from 'node:crypto'
import type { IncomingMessage, ServerResponse } from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { z } from 'zod/v4'
import { recordCreatedMedia } from '../ai/fileChanges/recordCreatedMedia'
import type { AiRunContext } from '../ai/types'
import { runMediaProcess } from './MediaProcess'
import { acquireMediaRender } from './RenderQueue'
import { ElectronDrawingHost } from './engine/ElectronDrawingHost'
import { parseDrawingArgs } from './engine/protocol'
import { failure } from './video/protocol'

const execute = async (ctx: AiRunContext, cli: string, argv: string[], signal: AbortSignal) => {
  const { operation, out, media, movie } = parseDrawingArgs(argv)
  const finish = operation === 'render' ? ctx.engineTask.writes.start() : undefined
  let release: (() => void) | undefined
  const host = new ElectronDrawingHost()
  const temp = path.join(path.dirname(out), `.${randomUUID()}.part${path.extname(out)}`)
  try {
    release = await acquireMediaRender(signal)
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
    release?.()
    finish?.()
    if (operation === 'render') await fs.rm(temp, { force: true })
  }
}

export async function handleMediaCommand(
  ctx: AiRunContext,
  cli: string,
  video: boolean,
  req: IncomingMessage,
  res: ServerResponse
) {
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
    if (ctx.engineTask.closed) throw new Error('RUN_CLOSED')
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
      const result = await executeVideoCommand({ ...ctx, abortSignal: signal }, argv, cwd, progress)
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
}
