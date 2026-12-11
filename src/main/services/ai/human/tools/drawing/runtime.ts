import { buildDrawingTaskInput } from '../../prompts/drawing'
import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import type { AiRunContext } from '../../../types'
import type { AiArtifactRef } from '../../../../../../shared/types'
import { ElectronDrawingHost } from '../../../../media/engine/ElectronDrawingHost'
import { mediaBinaries, runMediaProcess } from '../../../../media/MediaProcess'
import { acquireMediaRender } from '../../../../media/RenderQueue'
import { recordCreatedMedia } from '../../../fileChanges/recordCreatedMedia'
import type { DrawingRenderResult } from '../../../../media/engine/protocol'
import type { DrawingInput, DrawingOutput } from './toolSchemas'

// Reuse one launcher per application runtime.
const commandEnvironment = async (): Promise<Record<string, string>> => {
  const bin = path.join(app.getPath('userData'), 'runtime', 'bin')
  await fs.mkdir(bin, { recursive: true })
  const launcher = path.join(
    bin,
    process.platform === 'win32' ? 'ncurator-drawing.cmd' : 'ncurator-drawing'
  )
  const script =
    process.platform === 'win32'
      ? '@echo off\r\n"%NCURATOR_NODE%" "%NCURATOR_DRAWING_CLI%" %*\r\n'
      : '#!/bin/sh\nexec "$NCURATOR_NODE" "$NCURATOR_DRAWING_CLI" "$@"\n'
  if ((await fs.readFile(launcher, 'utf8').catch(() => '')) !== script)
    await fs.writeFile(launcher, script, { mode: 0o755 })
  const pathKey = Object.keys(process.env).find((key) => key.toLowerCase() === 'path') || 'PATH'
  return {
    [pathKey]: bin + path.delimiter + (process.env[pathKey] || ''),
    NCURATOR_NODE: process.execPath,
    NCURATOR_DRAWING_CLI: path.join(app.getAppPath(), 'out', 'main', 'drawingCli.js'),
    ELECTRON_RUN_AS_NODE: '1'
  }
}

const registerRenderedFile = async (
  ctx: AiRunContext,
  rendered: DrawingRenderResult
): Promise<AiArtifactRef[]> => {
  if (!path.isAbsolute(rendered.outputPath) || !path.isAbsolute(rendered.scenePath))
    throw new Error('Drawing result paths must be absolute')
  await fs.access(rendered.scenePath)
  const info = JSON.parse(
    await runMediaProcess(
      mediaBinaries().ffprobe,
      [
        '-v',
        'error',
        '-show_entries',
        'stream=codec_type,width,height',
        '-of',
        'json',
        rendered.outputPath
      ],
      ctx.abortSignal
    )
  ) as { streams?: { codec_type: string; width?: number; height?: number }[] }
  if (
    !info.streams?.some((stream) => stream.codec_type === 'video' && stream.width && stream.height)
  )
    throw new Error('生成结果无法解码')
  const capability = /\.(mp4|webm)$/iu.test(rendered.outputPath) ? 'video' : 'image'
  await recordCreatedMedia(ctx, rendered.outputPath, capability, await fs.readFile(rendered.outputPath))
  return [
    { kind: 'file', capability, operation: 'created', path: rendered.outputPath, fileName: path.basename(rendered.outputPath) },
    { kind: 'file', capability: 'text_file', operation: 'created', path: rendered.scenePath, fileName: path.basename(rendered.scenePath) }
  ]
}

export const createDrawing = async (
  ctx: AiRunContext,
  args: DrawingInput,
  toolCallId: string,
  executionId?: string
): Promise<{ result: string; artifacts: AiArtifactRef[] }> => {
  const release = await acquireMediaRender(ctx.abortSignal)
  const host = new ElectronDrawingHost()
  let rendered: DrawingRenderResult | undefined
  try {
    ctx.checkCancelled()
    const environment = {
      ...(await commandEnvironment()),
      ...(await host.open((result) => {
        rendered = result
      }))
    }
    const children = await ctx.delegateToSubagent(
      [{ name: args.name, instruction: buildDrawingTaskInput(args) }],
      toolCallId,
      { profile: 'drawing', environment, signal: ctx.abortSignal, executionId }
    )
    ctx.checkCancelled()
    const child = children[0]
    if (child?.status !== 'completed') throw new Error(child?.result || '绘画子任务没有完成')
    if (!rendered)
      throw new Error(['绘画子任务未生成成品', child.result].filter(Boolean).join('\n'))
    const extension = path.extname(rendered.outputPath).slice(1).toLowerCase()
    if (extension !== args.format && !(args.format === 'jpeg' && extension === 'jpg'))
      throw new Error(`成品格式与要求的 ${args.format} 不一致：${rendered.outputPath}`)
    const artifacts = await registerRenderedFile(ctx, rendered)
    return { result: child.result || '', artifacts }
  } finally {
    host.close()
    release()
  }
}

export const startDrawing = (ctx: AiRunContext, args: DrawingInput, toolCallId: string): DrawingOutput => {
  ctx.checkCancelled()
  const id = randomUUID()
  const controller = new AbortController()
  const onAbort = () => controller.abort()
  ctx.abortSignal?.addEventListener('abort', onAbort, { once: true })
  if (ctx.abortSignal?.aborted) onAbort()
  const signal = controller.signal
  const background = ctx.backgroundTasks
  background.register({
    id, partnerId: ctx.partnerId, runId: ctx.runId, ownerRunId: ctx.ownerRunId,
    name: args.name, kind: 'drawing', status: 'queued', createdAt: Date.now(),
    messages: [{ id, kind: 'request', text: args.prompt }]
  }, onAbort)
  const work = async () => {
    try {
      await ctx.waitForToolReceipt(toolCallId, signal)
      const result = await createDrawing({
        ...ctx, abortSignal: signal,
        checkCancelled: () => signal.throwIfAborted()
      }, args, toolCallId, id)
      await background.finish(id, 'completed', {
        messages: [...(background.get(id)?.messages ?? []), { id: `${id}:result`, kind: 'result', text: result.result }],
        artifacts: result.artifacts
      })
    } catch (error) {
      await background.finish(id, signal.aborted ? 'cancelled' : 'failed', {
        messages: [...(background.get(id)?.messages ?? []), {
          id: `${id}:result`, kind: 'result', text: signal.aborted ? '绘画已终止' : error instanceof Error ? error.message : String(error)
        }]
      })
    } finally {
      ctx.abortSignal?.removeEventListener('abort', onAbort)
    }
  }
  void work().catch(error => console.error('[DRAWING]', error))
  return { taskId: id, name: args.name, status: 'accepted' }
}
