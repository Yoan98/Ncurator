import { nativeImage } from 'electron'
import { createHash, randomUUID } from 'node:crypto'
import { open, realpath, stat, unlink } from 'node:fs/promises'
import { basename, extname, isAbsolute, join } from 'node:path'
import {
  readImagePathsFromInput,
  readImageDisplayName
} from '../../../shared/workbench/readImageThumbUtils'
import { classifyMarkdownHref } from '../../../shared/markdownLink'
import { ensurePartnerAssetBucket } from '../assets/WorkspaceAssetService'
import type { AttachmentService } from '../attachments/AttachmentService'
import type { AiFileChangeRecord, ChatMessage, ChatMessageLogRecord } from '../../../shared/types'

const mimeTypes: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.mov': 'video/quicktime',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg'
}
const mime = (path: string) => mimeTypes[extname(path).toLowerCase()] ?? 'application/octet-stream'
type Resource = {
  path: string
  run?: string
  partner: string
  name: string
  size: number
  modified: number
  ino: number
  at: number
}
type Upload = {
  partner: string
  total: number
  ino?: number
  dev?: number
  path: string
  offset: number
  at: number
  ready: boolean
  busy: boolean
}
const chunk = 64 * 1024
const uploadMax = 512 * 1024 * 1024
export type Input = Record<string, unknown>

export class RemoteFiles {
  private files = new Map<string, Resource>()
  private uploads = new Map<string, Upload>()
  private thumbs = new Map<string, Buffer>()
  constructor(private readonly attachments: AttachmentService) {}

  // Resolve only calls paired with a successful result in this run. Never trust a
  // path from the remote client or the renderer, even during live projection.
  async processFiles(
    partner: string,
    run: string,
    message: string,
    records: ChatMessageLogRecord[]
  ) {
    type FileInfo = Awaited<ReturnType<RemoteFiles['describe']>>[number]
    const reads = new Map<string, (FileInfo & { web?: string })[]>()
    const inputs = new Map<string, { name: string; paths: string[] }>()
    for (const { entry, partnerId, runId, createdAt } of records) {
      if (partnerId !== partner || runId !== run) continue
      if (entry.kind === 'assistant') {
        for (const { id, name, args } of entry.toolCalls) {
          if (name === 'read_image') inputs.set(id, { name, paths: readImagePathsFromInput(args) })
          if (name === 'file_read' && 'sourcePath' in args && typeof args.sourcePath === 'string')
            inputs.set(id, { name, paths: [args.sourcePath] })
        }
      }
      if (entry.kind !== 'tool') continue
      const call = inputs.get(entry.toolCallId)
      inputs.delete(entry.toolCallId)
      if (!entry.ok || !call || entry.toolName !== call.name) continue
      const files: (FileInfo & { web?: string })[] = []
      for (const [index, path] of call.paths.entries()) {
        const image = entry.images?.[index]
        if (call.name === 'read_image') {
          if (!image || !image.mimeType.startsWith('image/')) continue
          if (/^https?:\/\//i.test(path)) {
            if (image.path === path)
              files.push({
                id: entry.toolCallId + ':' + index,
                name: readImageDisplayName(path),
                size: image.sizeBytes,
                mime: image.mimeType,
                web: path
              })
            continue
          }
        }
        const file = await this.issue(partner, run, message, path, createdAt)
        if (file) files.push(file)
      }
      if (files.length) reads.set(entry.toolCallId, files)
    }
    return reads
  }

  private async issue(
    partner: string,
    run: string | undefined,
    message: string,
    original: string,
    readAt?: number
  ) {
    if (!isAbsolute(original) || /^[\\/]{2}/.test(original)) return
    try {
      const path = await realpath(original)
      const current = await stat(path)
      const { size, mtimeMs, ino } = current
      if (!current.isFile() || (readAt !== undefined && Math.floor(mtimeMs) > readAt)) return
      const id = createHash('sha256')
        .update(JSON.stringify([partner, message, path, mtimeMs, size, ino]))
        .digest('base64url')
      const name = basename(path)
      if (!this.files.has(id) && this.files.size >= 2048)
        this.files.delete(this.files.keys().next().value!)
      this.files.set(id, { path, run, partner, size, modified: mtimeMs, ino, name, at: Date.now() })
      return { id, name, size, mime: mime(path) }
    } catch {
      return
    }
  }

  async describe(message: ChatMessage, changes: AiFileChangeRecord[] = []) {
    const paths = new Set<string>()
    const links = new Map<string, string[]>()
    const changed = new Map(changes.map((record) => [record.path, record]))
    if (message.role === 'user') {
      for (const item of message.attachments ?? [])
        if (item.kind !== 'directory' && item.status === 'ready') paths.add(item.path)
    }
    for (const link of message.linkAccess ?? []) {
      if (link.resourceType !== 'file' || link.accessStatus !== 'accessible') continue
      const href = classifyMarkdownHref(link.href)
      if (href.type !== 'file') continue
      paths.add(href.path)
      links.set(href.path, [...(links.get(href.path) ?? []), link.href])
    }
    for (const item of changes) if (item.path) paths.add(item.path)
    const result = new Map<
      string,
      {
        id: string
        name: string
        size: number
        mime: string
        links?: string[]
        change?: {
          order: number
          status: string
          operation: string
          insertCount?: number
          deleteCount?: number
        }
        missing?: boolean
      }
    >()
    for (const original of paths) {
      if (!isAbsolute(original) || /^[\\/]{2}/.test(original)) continue
      const record = changed.get(original)
      const change = record && {
        order: changes.indexOf(record),
        status: record.status,
        operation: record.operation,
        insertCount: record.insertCount,
        deleteCount: record.deleteCount
      }
      const file = await this.issue(message.partner_id, message.runId, message.id, original)
      if (file) {
        const { id } = file
        const previous = result.get(id)
        result.set(id, {
          ...file,
          change: previous?.change ?? change,
          links: [...(previous?.links ?? []), ...(links.get(original) ?? [])]
        })
      } else if (change && record) {
        const id = 'missing-' + record.id
        result.set(id, {
          id,
          name: basename(original),
          size: 0,
          mime: mime(original),
          change,
          missing: true
        })
      }
    }
    return [...result.values()]
  }

  // File handles are issued from the desktop's message projection. Never accept a path from a browser.
  async read(input: Input, stillAvailable: (id: string, run?: string) => Promise<boolean>) {
    const id = String(input.resource)
    const file = this.files.get(id)
    if (!file || !(await stillAvailable(file.partner, file.run))) throw new Error('missing')
    const handle = await open(file.path, 'r')
    try {
      const current = await handle.stat()
      if (
        !current.isFile() ||
        current.ino !== file.ino ||
        current.size !== file.size ||
        current.mtimeMs !== file.modified ||
        (await realpath(file.path)) !== file.path
      )
        throw new Error('changed')
      file.at = Date.now()
      let thumbnail: Buffer | undefined
      if (input.preview === true && /^(image|video)\//.test(mime(file.path))) {
        thumbnail = this.thumbs.get(id)
        if (!thumbnail) {
          const image = await nativeImage.createThumbnailFromPath(file.path, {
            width: 640,
            height: 480
          })
          if (image.isEmpty()) throw new Error('missing')
          thumbnail = image.toJPEG(78)
          if (this.thumbs.size >= 40) this.thumbs.delete(this.thumbs.keys().next().value!)
          this.thumbs.set(id, thumbnail)
        }
      }
      const size = thumbnail?.length ?? file.size
      if (input.op === 'stat')
        return { size, name: file.name, mime: thumbnail ? 'image/jpeg' : mime(file.path) }
      const { offset, length } = input
      if (
        typeof offset !== 'number' ||
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        typeof length !== 'number' ||
        !Number.isSafeInteger(length) ||
        length < 1 ||
        length > chunk ||
        offset + length > size
      )
        throw new Error('range')
      if (thumbnail) return { bytes: thumbnail.subarray(offset, offset + length) }
      const data = Buffer.alloc(length)
      const { bytesRead } = await handle.read(data, 0, length, offset)
      if (bytesRead !== length) throw new Error('changed')
      return { bytes: data }
    } finally {
      await handle.close()
    }
  }

  async upload(peer: string, partner: string, input: Input) {
    const { name, offset, bytes, total, token } = input
    if (
      typeof name !== 'string' ||
      !name ||
      name.length > 180 ||
      /[<>:"/\\|?*\p{Cc}]|[. ]$/u.test(name) ||
      /^(con|aux|prn|nul|com\d|lpt\d)(\.|$)/i.test(name) ||
      typeof total !== 'number' ||
      !Number.isSafeInteger(total) ||
      total <= 0 ||
      total > uploadMax ||
      !Buffer.isBuffer(bytes) ||
      bytes.length > chunk ||
      typeof token !== 'string' ||
      !/^[\da-f-]{36}$/.test(token)
    )
      throw new Error('invalid')
    const key = peer + ':' + token
    const data = bytes
    if (data.length === 0 || typeof offset !== 'number' || offset + data.length > total)
      throw new Error('invalid')
    let file = this.uploads.get(key)
    if (file) {
      if (
        file.partner !== partner ||
        total !== file.total ||
        file.busy ||
        basename(file.path) !== name
      )
        throw new Error('invalid')
      if (file.offset === offset + data.length) return { offset: file.offset }
      if (file.ready || offset !== file.offset) throw new Error('offset')
    } else {
      if (offset !== 0 || this.uploads.size >= 16) throw new Error('invalid')
      // Reserve before the first await so cancellation and concurrent uploads see the slot.
      file = { partner, total, path: '', offset: 0, at: Date.now(), ready: false, busy: false }
      this.uploads.set(key, file)
    }
    file.busy = true
    try {
      if (!file.path) {
        const dir = await ensurePartnerAssetBucket(partner, randomUUID())
        file.path = join(await realpath(dir), name)
        if (this.uploads.get(key) !== file) throw new Error('cancelled')
      }
      const handle = await open(file.path, offset ? 'r+' : 'wx')
      try {
        const current = await handle.stat()
        if (
          !current.isFile() ||
          current.size !== offset ||
          current.nlink !== 1 ||
          (offset && (current.ino !== file.ino || current.dev !== file.dev)) ||
          (await realpath(file.path)) !== file.path
        )
          throw new Error('changed')
        file.ino = current.ino
        file.dev = current.dev
        const written = await handle.write(data, 0, data.length, offset)
        if (written.bytesWritten !== data.length) throw new Error('incomplete')
      } finally {
        await handle.close()
      }
      if (this.uploads.get(key) !== file) throw new Error('cancelled')
      file.offset += data.length
      file.at = Date.now()
      file.ready = file.offset === total
      return { offset: file.offset }
    } catch (error) {
      if (this.uploads.get(key) === file) this.uploads.delete(key)
      this.discard(file)
      throw error
    } finally {
      file.busy = false
    }
  }

  async prepare(peer: string, partner: string, tokens: string[]) {
    const entries = tokens.map((token) => {
      const key = peer + ':' + token
      const file = this.uploads.get(key)
      if (!file?.ready || file.busy || file.partner !== partner) throw new Error('missing')
      return { key, file }
    })
    // A send owns its attachments until submit settles, even if the user signs out.
    for (const { file } of entries) file.busy = true
    const release = (consumed: boolean) => {
      for (const { key, file } of entries) {
        file.busy = false
        if (this.uploads.get(key) === file) {
          if (consumed) this.uploads.delete(key)
        } else if (!consumed) this.discard(file)
      }
    }
    try {
      const items = await Promise.all(
        entries.map(async ({ file }) => {
          const current = await stat(file.path)
          if (
            current.ino !== file.ino ||
            current.dev !== file.dev ||
            current.size !== file.total ||
            (await realpath(file.path)) !== file.path
          )
            throw new Error('changed')
          return this.attachments.createAttachmentFromPath({
            filePath: file.path,
            mimeType: mime(file.path)
          })
        })
      )
      if (entries.some(({ key, file }) => this.uploads.get(key) !== file))
        throw new Error('cancelled')
      return { items, release }
    } catch (error) {
      release(false)
      throw error
    }
  }

  private discard(file: Upload) {
    if (file.ino === undefined) return
    void stat(file.path)
      .then(async (current) => {
        if (
          current.ino === file.ino &&
          current.dev === file.dev &&
          (await realpath(file.path)) === file.path
        )
          await unlink(file.path)
      })
      .catch(() => {})
  }

  private cancel(key: string, file: Upload) {
    this.uploads.delete(key)
    if (!file.busy) this.discard(file)
  }

  expirePeer(peer: string) {
    for (const [key, file] of this.uploads) if (key.startsWith(peer + ':')) this.cancel(key, file)
  }

  expire(all = false) {
    for (const [key, file] of this.files)
      if (all || Date.now() - file.at > 3600_000) {
        this.files.delete(key)
        this.thumbs.delete(key)
      }
    for (const [key, file] of this.uploads)
      if (all || (!file.busy && Date.now() - file.at > 3600_000)) this.cancel(key, file)
  }
}
