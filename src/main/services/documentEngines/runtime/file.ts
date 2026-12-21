import { createHash, randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { request } from 'node:http'
import path from 'node:path'
import { z } from 'zod'
import { hashFile } from '../../../utils/hashFile'
import type { FileChangeIdentity } from '../../ai/fileChanges/FileChangeSession'

type IndexDetails = { parameter: string; actual: number | string; min: number; max: number }
type ApiMiss = { target: string; candidates: string[] }

type ErrorDetails =
  | { relatedApi: string; property: string; expected: 'await' }
  | IndexDetails
  | ApiMiss
  | {
      parameter: string
      expected: string
      candidates?: string[]
      actual?: string | number
      relatedApi?: string
    }
  | { parameter: 'path'; target: string; allowedDirectory: string }
  | {
      relatedApi: string
      issues: { parameter: string; expected?: string; reason?: string; unsupported?: string[] }[]
    }
  | { targets: ApiMiss[] }
  | { parameter?: string; version: string; retry: 'inspect'; position?: string }
  | { object: string; property: string; members: string[]; relatedApi: string }
  | { count: number; relatedApi: string }
  | { reason: 'invalid_format' | 'file_or_version_changed' | 'unresolved_object' }
  | {
      sheet: string
      address: string
      calculationState: string
      relatedApi?: string
      snapshotApi?: string
      formula?: string
    }

export class DocumentError extends Error {
  readonly details?: ErrorDetails
  constructor(
    public readonly code: string,
    message: string | ErrorDetails = code,
    public readonly state?: string
  ) {
    super(typeof message === 'string' ? message : code)
    if (typeof message !== 'string') this.details = message
    else if (code === 'STALE_REF') this.details = { reason: 'unresolved_object' }
  }
}

const publication = z.object({
  path: z.string().min(1),
  operation: z.enum(['created', 'updated']),
  checksum: z.string().regex(/^[a-f0-9]{64}$/)
})
const failure = z.object({
  code: z.string(),
  message: z.string(),
  allowedDirectory: z.string().min(1).optional(),
  state: z.enum(['not_written', 'written_unconfirmed', 'unknown'])
})
function fileVersion(target: string, checksum: string) {
  return createHash('sha256').update(target).update(checksum).digest('hex').slice(0, 20)
}

// The launcher replaces argv[1] with the user script after acquiring its lease.
export const runtimeDirectory = path.dirname(process.argv[1] ?? process.execPath)
const saved = new Map<string, z.infer<typeof publication>>()
let endpoint: string | undefined
let root: string | undefined

export const configureRuntime = (url: string) => {
  root = url
}
export const previewPath = async () => {
  if (!root) throw new DocumentError('RUN_CLOSED')
  const response = await fetch(root + '/preview', { method: 'POST' })
  if (!response.ok) throw new DocumentError('PREVIEW_UNAVAILABLE')
  return path.join(await response.text(), randomUUID() + '.png')
}

export async function renderWordPreview(bytes: Uint8Array, page?: number) {
  if (!root) throw new DocumentError('RUN_CLOSED')
  const response = await fetch(root + '/word-preview', {
    method: 'POST',
    headers: page === undefined ? {} : { 'x-document-page': String(page) },
    body: new Uint8Array(bytes)
  })
  const data = await response.json()
  if (!response.ok) {
    const result = failure.parse(data)
    throw new DocumentError(result.code, result.message)
  }
  return z
    .object({
      renderer: z.string(),
      pages: z.number(),
      images: z.array(
        z.object({
          index: z.number(),
          path: z.string(),
          width: z.number(),
          height: z.number()
        })
      )
    })
    .parse(data)
}

export const startScript = async (url: string) => {
  const lease = await new Promise<import('node:http').IncomingMessage>((resolve, reject) => {
    const req = request(url + '/run', { method: 'POST', agent: false }, resolve)
    req.on('error', reject)
    req.end()
  })
  if (lease.statusCode !== 200) {
    lease.destroy()
    throw new DocumentError('RUN_CLOSED')
  }
  let id = ''
  for await (const chunk of lease.iterator({ destroyOnReturn: false })) {
    id += String(chunk)
    if (id.includes('\n')) break
  }
  if (!id.trim()) throw new DocumentError('RUN_CLOSED')
  endpoint = url + '/' + id.trim()
  lease.on('error', () => {
    endpoint = undefined
  })
  lease.socket.unref()
  process.once('beforeExit', () => {
    lease.destroy()
    if (saved.size)
      console.log(
        JSON.stringify({
          saved: [...saved.values()].map(({ path, operation, checksum }) => ({
            path,
            operation,
            version: fileVersion(path, checksum)
          }))
        })
      )
  })
}

const checksum = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')

export async function openFile<T>(
  file: string,
  extension: string,
  parse: (bytes: Buffer) => T | Promise<T>
) {
  const target = path.resolve(file)
  if (path.extname(target).toLowerCase() !== extension)
    throw new DocumentError('UNSUPPORTED_FORMAT', target)
  const bytes = await readFile(target)
  const binding = new FileBinding(extension, { target, version: checksum(bytes) })
  return { binding, data: await parse(bytes) }
}

// Keep publication state out of the public object tree. Never fall back to an
// ordinary fs write when the owning terminal or its review session disappears.
export class FileBinding {
  #saving = false
  constructor(
    private readonly extension: string,
    private current?: { target: string; version: string }
  ) {}

  // A lazy baseline avoids keeping a second compressed presentation alive.
  // Never compare the new bytes to themselves after a save or an external edit.
  snapshot() {
    const expected = this.current
    return async () => {
      if (!expected) return null
      const bytes = await readFile(expected.target).catch(() => null)
      return bytes && checksum(bytes) === expected.version ? bytes : null
    }
  }

  version(): string {
    if (!this.current) throw new DocumentError('PATH_REQUIRED')
    return fileVersion(this.current.target, this.current.version)
  }

  ref(localId: string): string {
    return this.version() + ':' + localId
  }

  resolve(ref: string): string {
    const prefix = this.ref('')
    if (typeof ref !== 'string' || !/^[0-9a-f]{20}:.+/u.test(ref))
      throw new DocumentError('STALE_REF', { reason: 'invalid_format' })
    if (!ref.startsWith(prefix))
      throw new DocumentError('STALE_REF', { reason: 'file_or_version_changed' })
    return ref.slice(prefix.length)
  }

  async save(
    serialize: () => Uint8Array | Promise<Uint8Array>,
    file?: string,
    identity?: FileChangeIdentity
  ) {
    if (!endpoint) throw new DocumentError('RUN_CLOSED')
    if (this.#saving) throw new DocumentError('SAVE_IN_PROGRESS')
    const target = file === undefined ? this.current?.target : path.resolve(file)
    if (!target) throw new DocumentError('PATH_REQUIRED')
    if (path.extname(target).toLowerCase() !== this.extension)
      throw new DocumentError('UNSUPPORTED_WRITE', target)
    this.#saving = true
    try {
      // Pin the destination before serialization. Saving back to an open document
      // must never accept a newer disk version as its own baseline.
      const same = this.current?.target === target
      const version = same
        ? this.current!.version
        : await hashFile(target).catch((error: Error) => {
            if ('code' in error && error.code === 'ENOENT') return 'new'
            throw error
          })
      const bytes = await serialize()
      const metadata = same && identity ? Buffer.from(JSON.stringify(identity)) : undefined
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'x-document-path': encodeURIComponent(target),
          ...(metadata && { 'x-document-metadata-length': String(metadata.length) }),
          'x-document-version': version,
          ...(!same && { 'x-document-save-as': '1' })
        },
        body: metadata ? new Blob([metadata, new Uint8Array(bytes)]) : new Uint8Array(bytes)
      }).catch(() => {
        throw new DocumentError('SAVE_UNCERTAIN', target, 'unknown')
      })
      const payload: unknown = await response.json().catch(() => null)
      if (!response.ok) {
        const { data } = failure.safeParse(payload)
        if (!data) throw new DocumentError('SAVE_UNCERTAIN', target, 'unknown')
        if (data.code === 'PATH_OUT_OF_SCOPE' && data.allowedDirectory)
          throw new DocumentError(
            data.code,
            {
              parameter: 'path',
              target,
              allowedDirectory: data.allowedDirectory
            },
            data.state
          )
        throw new DocumentError(data.code, data.message, data.state)
      }
      const { data: result } = publication.safeParse(payload)
      if (!result) throw new DocumentError('SAVE_UNCERTAIN', target, 'unknown')
      if (result.checksum !== checksum(bytes))
        throw new DocumentError('VERIFY_FAILED', target, 'written_unconfirmed')
      this.current = { target: result.path, version: result.checksum }
      saved.set(result.path, result)
    } finally {
      this.#saving = false
    }
  }
}

// Retain a genuine Promise for Promise.all, chaining and await. Only access
// to members of the eventual SDK object signals a missing await.
export function opened<T extends object>(prototype: T, pending: Promise<T>): Promise<T> {
  for (const property of Object.getOwnPropertyNames(prototype)) {
    if (property in pending) continue
    const fail = () => {
      void pending.catch(() => {})
      throw new DocumentError('MISSING_AWAIT', {
        property,
        relatedApi: prototype.constructor.name + '.open',
        expected: 'await'
      })
    }
    Object.defineProperty(pending, property, { get: fail, set: fail })
  }
  return pending
}

// Expose only the declared object surface. A typo must fail even in a script
// that doesn't use TypeScript. Keep private fields usable by binding methods
// to the genuine instance rather than the proxy.
export function sdkObject<T extends object>(instance: T): T {
  Object.preventExtensions(instance)
  return new Proxy(instance, {
    get(target, key) {
      // Promise assimilation and JSON serialization probe these optional hooks.
      if (
        typeof key === 'string' &&
        key !== 'then' &&
        key !== 'toJSON' &&
        !Reflect.has(target, key)
      )
        throw unknownProperty(target, key)
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(target, key, value) {
      const property = memberDescriptor(target, key)
      if (!property) throw unknownProperty(target, key)
      if (!property.set || !Reflect.set(target, key, value))
        throw new DocumentError('READ_ONLY_PROPERTY', String(key))
      return true
    }
  })
}

function* prototypes(target: object): Generator<object> {
  for (
    let p = Object.getPrototypeOf(target);
    p && p !== Object.prototype;
    p = Object.getPrototypeOf(p)
  )
    yield p
}

function memberDescriptor(target: object, key: PropertyKey) {
  for (const p of prototypes(target)) {
    const member = Object.getOwnPropertyDescriptor(p, key)
    if (member) return member
  }
  return undefined
}

function unknownProperty(target: object, key: PropertyKey) {
  const members = [...prototypes(target)]
    .flatMap((p) => Object.getOwnPropertyNames(p))
    .filter((name) => !['constructor', 'inspect', 'version'].includes(name))
  const object = target.constructor.name
  const error = new DocumentError('UNKNOWN_PROPERTY', {
    object,
    property: String(key),
    members: [...new Set(members)],
    relatedApi: object
  })
  error.message = object + '.' + String(key)
  return error
}
