import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

const files = [
  {
    name: 'model.bin',
    size: 19793605,
    hash: '105a8a6a578af5d8225d56c8029991a76161f1748bfdc69185daa8f32f6789f1'
  },
  {
    name: 'runtime.bin',
    size: 3142919,
    hash: '82634aed4e860ca3f333733a9f5a4563ca3d3290daf223d8026474122aab4c57'
  }
]
const total = files.reduce((sum, file) => sum + file.size, 0)
const digest = (part: Uint8Array): string => createHash('sha256').update(part).digest('hex')

export async function loadVoicePack(
  root: string,
  origin: string,
  download: boolean,
  signal: AbortSignal,
  progress: (percent: number) => void,
  request: typeof fetch
): Promise<Uint8Array[] | null> {
  const dir = join(root, 'voice', 'zh-v1')
  const parts: Uint8Array[] = []
  let received = 0
  let last = -1
  for (const file of files) {
    signal.throwIfAborted()
    const path = join(dir, file.name)
    if ((await stat(path).catch(() => null))?.size === file.size) {
      const bytes = await readFile(path, { signal })
      if (digest(bytes) === file.hash) {
        received += bytes.length
        parts.push(bytes)
        continue
      }
    }
    if (!download) return null
    const response = await request(origin + '/voice/zh-v1/' + file.name, {
      signal,
      credentials: 'omit',
      redirect: 'error',
      cache: 'no-store'
    })
    if (!response.ok || !response.body) throw new Error('Voice pack unavailable')
    const reader = response.body.getReader()
    const bytes = new Uint8Array(file.size)
    let offset = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes.set(chunk.value, offset)
        offset += chunk.value.length
        const percent = Math.floor(((received + offset) * 100) / total)
        if (percent !== last) progress((last = percent))
      }
    } finally {
      await reader.cancel().catch(() => undefined)
    }
    if (offset !== file.size || digest(bytes) !== file.hash)
      throw new Error('Voice pack integrity check failed')
    signal.throwIfAborted()
    await mkdir(dir, { recursive: true })
    const temp = path + '.' + randomUUID()
    try {
      await writeFile(temp, bytes, { signal })
      await rename(temp, path)
    } finally {
      await rm(temp, { force: true })
    }
    received += offset
    parts.push(bytes)
  }
  return parts
}
