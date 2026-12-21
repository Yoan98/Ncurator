import { randomUUID } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import fs from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { Unzip } from 'fflate'
import { z } from 'zod'
import { ensurePartnerAssetBucket } from '../../assets/WorkspaceAssetService'
import { FilePublicationError } from '../../ai/fileChanges/FileChangeSession'
import { writeLauncher } from '../../ai/human/tools/terminal/launcher'
import { acquireRunFile, releaseRunFiles } from '../../ai/run/fileLease'
import type { AiRunContext } from '../../ai/types'
import { documentEngines } from '../commands'
import { axisEdit } from '../excel/axes'

const formats = {
  '.pdf': { capability: 'pdf', part: null },
  '.docx': { capability: 'docx', part: 'word/document.xml' },
  '.xlsx': { capability: 'excel', part: 'xl/workbook.xml' },
  '.pptx': { capability: 'ppt', part: 'ppt/presentation.xml' }
} as const

const formatFor = (file: string) => {
  const extension = path.extname(file).toLowerCase()
  if (
    extension === '.docx' ||
    extension === '.xlsx' ||
    extension === '.pptx' ||
    extension === '.pdf'
  )
    return formats[extension]
  throw Error('UNSUPPORTED_WRITE')
}

// Do not trust a path or a claimed format received from a script. Resolve links
// again per request, including the parent of a file that does not exist yet.
async function physicalPath(file: string): Promise<string> {
  if (!path.isAbsolute(file)) throw Error('INVALID_PATH')
  try {
    return await fs.realpath(file)
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error
    const parent = path.dirname(file)
    if (parent === file) throw error
    return path.join(await physicalPath(parent), path.basename(file))
  }
}

async function destination(ctx: AiRunContext, cwd: string, target: string, saveAs: boolean) {
  const sourcePath = await physicalPath(target)
  const format = formatFor(sourcePath)
  if (format !== formatFor(target)) throw Error('UNSUPPORTED_WRITE')
  const roots = [cwd, ...ctx.workspaceRoots]
  const files: string[] = []
  for (const ref of ctx.referenceScope.selectedReferences) {
    if (ref.kind === 'directory') roots.push(ref.absolutePath)
    if (ref.kind === 'file') files.push(ref.absolutePath)
  }
  for (const item of ctx.referenceScope.attachments) {
    if (item.kind === 'directory') roots.push(item.path)
    else files.push(item.path)
  }
  for (const root of roots) {
    const from = await physicalPath(root)
    const relative = path.relative(from, sourcePath)
    if (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
      return { sourcePath, ...format }
  }
  if (!saveAs) {
    for (const file of files) {
      if (sourcePath === (await physicalPath(file))) return { sourcePath, ...format }
    }
  }
  throw Error('PATH_OUT_OF_SCOPE')
}

// Inspect ZIP entry names without inflating attachments into the Main process.
async function validateOfficePackage(file: string, part: string, signal: AbortSignal) {
  const missing = new Set(['[Content_Types].xml', '_rels/.rels', part])
  const archive = new Unzip((entry) => {
    missing.delete(entry.name)
  })
  for await (const chunk of createReadStream(file, { signal })) archive.push(chunk)
  archive.push(new Uint8Array(), true)
  if (missing.size) throw Error('INVALID_DOCUMENT')
}

const excelChanges = z.strictObject({ kind: z.literal('excel'), axes: z.array(axisEdit) })

// Carry the ordered edits with the very bytes they describe. They may span
// multiple chunks and must not depend on the HTTP header size limit.
async function receive(req: IncomingMessage, file: string, signal: AbortSignal) {
  const length = Number(req.headers['x-document-metadata-length'] ?? 0)
  if (!Number.isSafeInteger(length) || length < 0 || length > 8 * 1024 * 1024)
    throw Error('INVALID_METADATA')
  const output = createWriteStream(file, { flags: 'wx', mode: 0o600 })
  if (!length) {
    await pipeline(req, output, { signal })
    return undefined
  }
  const prefix = Buffer.alloc(length)
  let offset = 0
  async function* content(source: AsyncIterable<Buffer>) {
    for await (const chunk of source) {
      const n = offset < length ? chunk.copy(prefix, offset) : 0
      offset += n
      if (n < chunk.length) yield chunk.subarray(n)
    }
  }
  await pipeline(req, content, output, { signal })
  if (offset !== length) throw Error('INVALID_METADATA')
  try {
    return excelChanges.parse(JSON.parse(prefix.toString('utf8')))
  } catch {
    throw Error('INVALID_METADATA')
  }
}

async function publish(
  ctx: AiRunContext,
  cwd: string,
  writerId: string,
  req: IncomingMessage,
  signal: AbortSignal,
  scratch: string
) {
  const file = req.headers['x-document-path']
  const version = req.headers['x-document-version']
  if (
    typeof file !== 'string' ||
    typeof version !== 'string' ||
    !(version === 'new' || /^[a-f0-9]{64}$/.test(version))
  )
    throw Error('INVALID_REQUEST')
  const created = version === 'new'
  const saveAs = created || req.headers['x-document-save-as'] === '1'
  const target = decodeURIComponent(file)
  const encodedFile = path.join(scratch, randomUUID())
  try {
    const identity = await receive(req, encodedFile, signal)
    const { sourcePath, capability, part } = await destination(ctx, cwd, target, saveAs)
    if (identity && (saveAs || capability !== identity.kind)) throw Error('INVALID_METADATA')
    // A newly built document has never opened the target. Check the old
    // format and PDF edit permissions before replacing it.
    if (saveAs && !created) {
      if (part === null) {
        const { backend, prepare, writable } = await import('../pdf/native')
        await prepare()
        const original = new (backend().PDFDocument)(await fs.readFile(sourcePath, { signal }))
        try {
          if (!writable(original)) throw Error('UNSUPPORTED_WRITE')
        } finally {
          original.destroy()
        }
      } else await validateOfficePackage(sourcePath, part, signal)
    }
    if (part === null) {
      const { validatePdf } = await import('../pdf/validate')
      await validatePdf(await fs.readFile(encodedFile, { signal }))
    } else await validateOfficePackage(encodedFile, part, signal)
    ctx.checkCancelled()
    signal.throwIfAborted()
    acquireRunFile(writerId, sourcePath)
    const result = await ctx.writeFileChange({
      sourcePath,
      capability,
      identity,
      encodedFile,
      resetIdentity: saveAs,
      created,
      expectedChecksum: created ? undefined : version
    })
    return {
      path: result.record.path,
      operation: result.record.operation,
      checksum: result.checksum
    }
  } finally {
    await fs.rm(encodedFile, { force: true }).catch(console.error)
  }
}

type Writer = {
  id: string
  owner: AiRunContext
  signal: AbortSignal
  pending: Set<Promise<void>>
}

function reject(res: ServerResponse, error: Error, cwd?: string) {
  if (res.destroyed) return
  const details =
    error instanceof FilePublicationError
      ? { code: error.code, state: error.state, message: error.message }
      : {
          code: 'code' in error ? error.code : error.message,
          message: error.message,
          allowedDirectory: error.message === 'PATH_OUT_OF_SCOPE' ? cwd : undefined,
          state: 'not_written'
        }
  res.writeHead(400).end(JSON.stringify(details))
}

// The held /run response is a lease for one script, not for the whole shell.
// Both a normal exit and a killed process close it. An accepted publication
// must settle before the last owner is allowed to generate a file review.
export async function openDocumentCommands(initial: AiRunContext, cwd: string, cli: string) {
  let current = initial
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-documents-'))
  const bin = path.join(root, 'bin')
  const route = '/' + randomUUID()
  const writers = new Map<string, Writer>()
  const shutdown = new AbortController()
  const active = new Set<Promise<void>>()
  const server = createServer((req, res) => {
    const ctx = current
    if (req.method !== 'POST' || req.headers.origin || shutdown.signal.aborted)
      return void res.writeHead(404).end()
    if (req.url === route + '/preview') {
      void ensurePartnerAssetBucket(ctx.partnerId, 'document-preview-' + randomUUID())
        .then((directory) => res.end(directory))
        .catch((error: Error) => reject(res, error))
      return
    }
    if (req.url === route + '/word-preview') {
      const controller = new AbortController()
      res.on('close', () => controller.abort())
      const signal = AbortSignal.any([
        shutdown.signal,
        controller.signal,
        ...(ctx.abortSignal ? [ctx.abortSignal] : [])
      ])
      const work = (async () => {
        const page = req.headers['x-document-page']
        const chunks: Buffer[] = []
        for await (const chunk of req) chunks.push(chunk)
        signal.throwIfAborted()
        const renderWord =
          ctx.renderWordPreview ??
          (process.versions.electron ? (await import('../word/render')).renderWord : undefined)
        if (!renderWord) throw Error('RENDERER_UNAVAILABLE')
        const preview = await renderWord(
          Buffer.concat(chunks),
          ctx.partnerId,
          page === undefined ? undefined : Number(page),
          signal
        )
        res.end(JSON.stringify(preview))
      })()
        .catch((error: Error) => reject(res, error))
        .finally(() => active.delete(work))
      active.add(work)
      return
    }
    if (req.url === route + '/run') {
      try {
        ctx.checkCancelled()
        const finish = ctx.documentScope.start()
        const id = randomUUID()
        const key = route + '/' + id
        const controller = new AbortController()
        const signal = AbortSignal.any([
          controller.signal,
          shutdown.signal,
          ...(ctx.abortSignal ? [ctx.abortSignal] : [])
        ])
        // Shell input can start another task while a previous script is saving.
        // The lease keeps its original permissions, cancellation and review.
        const writer: Writer = { id, owner: ctx, signal, pending: new Set() }
        writers.set(key, writer)
        res.on('close', () => {
          writers.delete(key)
          controller.abort()
          void Promise.allSettled(writer.pending).then(() => {
            releaseRunFiles(id)
            finish()
          })
        })
        res.write(id + '\n')
      } catch (error) {
        reject(res, error as Error)
      }
      return
    }

    const writer = writers.get(req.url ?? '')
    if (!writer || writer.signal.aborted) return void res.writeHead(404).end()
    const work = publish(writer.owner, cwd, writer.id, req, writer.signal, root)
      .then((result) => {
        res.end(JSON.stringify(result))
      })
      .catch((error: Error) => reject(res, error, cwd))
      .finally(() => {
        writer.pending.delete(work)
        active.delete(work)
      })
    writer.pending.add(work)
    active.add(work)
  })
  const close = () => {
    if (shutdown.signal.aborted) return
    shutdown.abort()
    server.close()
    server.closeAllConnections()
    void Promise.allSettled(active)
      .then(() => fs.rm(root, { recursive: true, force: true }))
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
    const url = 'http://127.0.0.1:' + address.port + route
    for (const engine of documentEngines) await writeLauncher(bin, engine, cli, url)
    return {
      bin,
      bind(ctx: AiRunContext) {
        current = ctx
      },
      close
    }
  } catch (error) {
    close()
    throw error
  }
}
