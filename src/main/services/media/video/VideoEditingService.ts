import fs from 'node:fs/promises'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { z } from 'zod/v4'
import type { AiRunContext } from '../../ai/types'
import {
  resolveSafeTextFilePath,
  withTextFileMutationQueue
} from '../../ai/human/tools/textFile/textFileUtils'
import { assertEditableProject } from '../MediaOrigin'
import { operationSchema, canvasSchema, type Operation } from './schema'
import { parseVideoArgs, OperationError, failure } from './protocol'
import { applyOperation, validateProject, TrackConflict } from './editProject'
import { decodeProject, projectBytes, loadVideoRecipe } from './projectIO'
import { plainText, recipeDuration, endOf, type Project } from './recipe'
import { inspectMedia, type ImportCache } from './mediaInfo'
import { exportProject } from './exportProject'

type Request = ReturnType<typeof parseVideoArgs>
function timeline(p: Project, q: Extract<Request, { command: 'timeline' }>) {
  if (q.id) {
    const c = p.clips.find((c) => c.id === q.id)
    if (!c) throw Error('Unknown object ' + q.id)
    return c
  }
  if (!q.range && !q.track && q.offset === undefined) {
    const tracks: Record<string, number> = {}
    for (const c of p.clips) tracks[c.track] = (tracks[c.track] ?? 0) + 1
    return { canvas: p.canvas, duration: recipeDuration(p), tracks, master: p.master }
  }
  const clips = p.clips
    .filter(
      (c) =>
        (!q.track || c.track === q.track) &&
        (!q.range || (c.start < q.range.end && endOf(c) > q.range.start))
    )
    .sort((a, b) => a.start - b.start || a.track.localeCompare(b.track))
  const offset = q.offset ?? 0
  const items: {
    id: string
    track: string
    kind: string
    start: number
    end: number
    text?: string
    file?: string
  }[] = []
  let bytes = 0
  for (const c of clips.slice(offset, offset + 50)) {
    const item = {
      id: c.id,
      track: c.track,
      kind: c.kind,
      start: c.start,
      end: endOf(c),
      text: plainText(c)?.slice(0, 120),
      file: c.path && path.basename(c.path)
    }
    bytes += Buffer.byteLength(JSON.stringify(item))
    if (bytes > 12000) break
    items.push(item)
  }
  const next = offset + items.length
  return {
    items,
    total: clips.length,
    nextOffset: next < clips.length ? next : undefined,
    settings: q.track ? p.tracks?.[q.track] : undefined
  }
}
function operationFailure(error: unknown, index: number, op?: string) {
  const info = failure(error)
  const field = info.field ?? info.error.match(/^items\[\d+\]\.[\w.]+/)?.[0]
  return new OperationError(info.error, index, op, field)
}
async function newProject(ops: Operation[], dir: string, signal?: AbortSignal): Promise<Project> {
  let canvas
  for (const [i, op] of ops.entries()) {
    if (op.op === 'canvas') {
      canvas = { width: op.width, height: op.height, fps: op.fps }
      break
    }
    if (op.op !== 'insert' || op.track[0] !== 'V') continue
    for (const item of op.items) {
      if (!item.path || /\.(srt|vtt)$/i.test(item.path)) continue
      try {
        const info = await inspectMedia(path.resolve(dir, item.path), false, signal)
        if (info.width && info.height && info.duration) {
          canvas = canvasSchema.parse({
            width: info.width,
            height: info.height,
            fps: info.fps ?? '30'
          })
          break
        }
      } catch (e) {
        throw operationFailure(e, i, op.op)
      }
    }
    if (canvas) break
  }
  if (!canvas) throw Error('No existing project or video. Specify canvas width, height and fps.')
  return { version: 3, clips: [], canvas }
}
async function apply(ctx: AiRunContext, q: Extract<Request, { command: 'apply' }>) {
  const file = await resolveSafeTextFilePath({ sourcePath: q.file, allowMissing: true })
  const dir = path.dirname(file)
  const raw = z
    .array(z.record(z.string(), z.unknown()))
    .min(1)
    .parse(JSON.parse((await fs.readFile(q.operations, 'utf8')).replace(/^\uFEFF/, '')))
  const ops = raw.map((v, i) => {
    const parsed = operationSchema.safeParse(v)
    if (!parsed.success)
      throw operationFailure(parsed.error, i, typeof v.op === 'string' ? v.op : undefined)
    return parsed.data
  })
  return withTextFileMutationQueue(file, async () => {
    const bytes = await fs.readFile(file).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'ENOENT') throw err
    })
    if (bytes) await assertEditableProject(file)
    const p = bytes ? decodeProject(bytes, file) : await newProject(ops, dir, ctx.abortSignal)
    const ids: string[] = []
    const media: ImportCache = new Map()
    // Swaps and multi-clip moves may overlap while the batch is in progress.
    // Keep the original error position if the conflict survives to commit.
    let conflict: OperationError | undefined
    for (const [index, op] of ops.entries()) {
      ctx.abortSignal?.throwIfAborted()
      try {
        ids.push(...(await applyOperation(p, op, dir, ctx.abortSignal, media)))
        validateProject(p, index === ops.length - 1)
        conflict = undefined
      } catch (error) {
        if (!(error instanceof TrackConflict)) throw operationFailure(error, index, op.op)
        if (conflict?.message !== error.message) conflict = operationFailure(error, index, op.op)
      }
    }
    if (conflict) throw conflict
    ctx.checkCancelled()
    ctx.abortSignal?.throwIfAborted()
    await ctx.writeFileChange({
      sourcePath: file,
      buffer: projectBytes(p, file),
      created: !bytes,
      capability: 'text_file',
      expectedChecksum: bytes ? createHash('sha256').update(bytes).digest('hex') : undefined
    })
    return {
      duration: recipeDuration(p),
      createdIds: ids.length ? ids.slice(0, 20) : undefined,
      createdCount: ids.length > 20 ? ids.length : undefined
    }
  })
}
export async function executeVideoCommand(
  ctx: AiRunContext,
  argv: string[],
  cwd: string,
  progress?: (message: string) => void
) {
  const q = parseVideoArgs(argv, cwd)
  ctx.abortSignal?.throwIfAborted()
  if (q.command === 'probe') return inspectMedia(q.file, q.audio, ctx.abortSignal)
  if (q.command === 'apply') return apply(ctx, q)
  const project = /\.json$/i.test(q.file) ? await loadVideoRecipe(q.file) : undefined
  if (q.command === 'timeline') return timeline(project!, q)
  if (q.command === 'frames')
    return exportProject(
      ctx,
      project,
      {
        kind: 'frames',
        sourcePath: q.file,
        outputDir: q.out,
        times: q.times
      },
      progress
    )
  return exportProject(ctx, project, q.output, progress)
}
