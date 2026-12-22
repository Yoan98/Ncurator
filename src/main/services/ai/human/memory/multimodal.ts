import fs from 'node:fs/promises'
import { HumanMessage, isAIMessage, type BaseMessage } from '@langchain/core/messages'
import type { ChatMessageImageRef } from '../../../../../shared/types'
import { estimateTextTokens } from '../utils/tokenEstimate'

const IMAGE_REF_SCHEME = 'ncurator-image-ref:'
const MAX_RETAINED_IMAGES = 48
const MAX_INLINE_BYTES = 6 * 1024 * 1024
const COUNT_EVICTION_QUANTUM = 12
const BYTE_EVICTION_QUANTUM = 2 * 1024 * 1024

type ImageReferenceBlock = {
  type: 'image_url'
  image_url: {
    url: string
    mime_type: string
    size_bytes: number
    width: number
    height: number
  }
}

const encodeRef = (path: string): string => `${IMAGE_REF_SCHEME}${encodeURIComponent(path)}`
const decodeRef = (url: string): string | null => {
  if (!url.startsWith(IMAGE_REF_SCHEME)) return null
  try {
    return decodeURIComponent(url.slice(IMAGE_REF_SCHEME.length))
  } catch {
    return null
  }
}

const isImageReferenceBlock = (value: unknown): value is ImageReferenceBlock => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const block = value as { type?: unknown; image_url?: unknown }
  if (block.type !== 'image_url' || !block.image_url || typeof block.image_url !== 'object')
    return false
  const image = block.image_url as { url?: unknown; mime_type?: unknown }
  return (
    typeof image.url === 'string' &&
    image.url.startsWith(IMAGE_REF_SCHEME) &&
    typeof image.mime_type === 'string'
  )
}

export const createImageReferenceBlock = (image: ChatMessageImageRef): ImageReferenceBlock => ({
  type: 'image_url',
  image_url: {
    url: encodeRef(image.path),
    mime_type: image.mimeType,
    size_bytes: image.sizeBytes,
    width: image.width,
    height: image.height
  }
})

export const createImageReferenceMessage = (images: ChatMessageImageRef[]): HumanMessage =>
  new HumanMessage({
    content: [
      { type: 'text', text: '以下图片由工具按顺序返回，请直接结合图片内容继续处理。' },
      ...images.map(createImageReferenceBlock)
    ]
  })

type Occurrence = {
  messageIndex: number
  blockIndex: number
  path: string
  prefix: string
  size: number
  inlineBytes: number
  tokens: number
  omitted?: 'unavailable' | 'evicted'
  url?: string
}

const encodedBytes = (prefix: string, size: number): number =>
  Buffer.byteLength(prefix) + Math.ceil(size / 3) * 4

const collectImages = (messages: BaseMessage[]): Occurrence[] => {
  const images: Occurrence[] = []
  messages.forEach((message, messageIndex) => {
    if (message.getType() !== 'human' || !Array.isArray(message.content)) return
    message.content.forEach((block, blockIndex) => {
      if (block.type !== 'image_url') return
      const ref = isImageReferenceBlock(block) ? block.image_url : undefined
      const raw = block.image_url
      const path = ref
        ? decodeRef(ref.url)
        : raw && typeof raw === 'object' && 'url' in raw
          ? raw.url
          : raw
      if (!path || typeof path !== 'string') return
      const inline = /^\s*data:/i.test(path)
      const remote = /^https?:\/\//i.test(path)
      if (!ref && !inline && !remote) return
      const prefix = ref && !inline && !remote ? `data:${ref.mime_type};base64,` : ''
      const size =
        ref && Number.isSafeInteger(ref.size_bytes) && ref.size_bytes > 0 ? ref.size_bytes : 0
      const width = ref?.width || 1
      const height = ref?.height || 1
      images.push({
        messageIndex,
        blockIndex,
        path,
        prefix,
        size,
        inlineBytes: inline ? Buffer.byteLength(path) : remote ? 0 : encodedBytes(prefix, size),
        tokens: Math.max(256, Math.ceil(width / 512) * Math.ceil(height / 512) * 256)
      })
    })
  })
  return images
}

const applyBudget = (images: Occurrence[]): void => {
  const countOverage = Math.max(0, images.length - MAX_RETAINED_IMAGES)
  const countCut = Math.ceil(countOverage / COUNT_EVICTION_QUANTUM) * COUNT_EVICTION_QUANTUM
  let total = 0
  for (const image of images) {
    if (image.inlineBytes > MAX_INLINE_BYTES) image.omitted = 'evicted'
    if (!image.omitted) total += image.inlineBytes
  }
  if (!countCut && total <= MAX_INLINE_BYTES) return
  const byteCut =
    total > MAX_INLINE_BYTES ? Math.max(BYTE_EVICTION_QUANTUM, total - MAX_INLINE_BYTES) : 0

  // Batch eviction must not discard the newest tool/user images just to fill
  // a quantum. If that batch alone overflows, still protect its newest image.
  const latest = images.findLast((item) => !item.omitted)
  if (!latest) return
  const start = images.findIndex((item) => item.messageIndex === latest.messageIndex)
  const latestBytes = images
    .slice(start)
    .reduce((sum, item) => sum + (item.omitted ? 0 : item.inlineBytes), 0)
  const protectedStart =
    start >= countOverage && latestBytes <= MAX_INLINE_BYTES
      ? start
      : Math.max(countOverage, images.indexOf(latest))
  let released = 0
  for (let i = 0; i < protectedStart && (i < countCut || released < byteCut); i++) {
    const image = images[i]!
    if (image.omitted) continue
    image.omitted = 'evicted'
    released += image.inlineBytes
  }
}

// Bound allocation even if a cache entry is replaced between stat and read.
const loadImage = async (image: Occurrence): Promise<void> => {
  if (image.omitted || !image.prefix) return
  try {
    const file = await fs.open(image.path, 'r')
    try {
      const buffer = Buffer.allocUnsafe(image.size + 1)
      let offset = 0
      while (offset < buffer.length) {
        const { bytesRead } = await file.read(buffer, offset, buffer.length - offset, offset)
        if (!bytesRead) break
        offset += bytesRead
      }
      if (offset !== image.size) image.omitted = 'unavailable'
      else image.url = image.prefix + buffer.toString('base64', 0, offset)
    } finally {
      await file.close()
    }
  } catch {
    image.omitted = 'unavailable'
  }
}

const placeholder = (image: Occurrence) => {
  const path = /^\s*data:/i.test(image.path) ? '内联图片' : image.path
  return {
    type: 'text' as const,
    text:
      image.omitted === 'evicted'
        ? `[图片已从当前请求上下文移除：${path}。如需再次查看，请调用 read_image。]`
        : `[图片运行时文件已不可用：${path}。]`
  }
}

// Use the same decisions for token estimation and delivery. Encoded bytes and
// internal reference metadata are never tokenized as conversation text.
const render = (messages: BaseMessage[], images: Occurrence[], project: boolean) => {
  let cursor = 0
  let tokenEstimate = 0
  const projected = messages.map((message, messageIndex) => {
    if (isAIMessage(message) && message.tool_calls?.length) {
      tokenEstimate += estimateTextTokens(JSON.stringify(message.tool_calls))
    }
    if (!Array.isArray(message.content) || images[cursor]?.messageIndex !== messageIndex) {
      tokenEstimate += estimateTextTokens(
        typeof message.content === 'string' ? message.content : JSON.stringify(message.content)
      )
      return message
    }
    const text: typeof message.content = []
    const content = message.content.map((block, blockIndex) => {
      const image = images[cursor]
      if (!image || image.messageIndex !== messageIndex || image.blockIndex !== blockIndex) {
        text.push(block)
        return block
      }
      cursor++
      if (image.omitted) {
        const replacement = placeholder(image)
        text.push(replacement)
        return replacement
      }
      tokenEstimate += image.tokens
      if (!project || !isImageReferenceBlock(block)) return block
      return {
        type: 'image_url' as const,
        image_url: { url: image.prefix ? image.url! : image.path }
      }
    })
    tokenEstimate += estimateTextTokens(JSON.stringify(text))
    return project ? new HumanMessage({ content }) : message
  })
  return { messages: projected, tokenEstimate }
}

export const projectMainModelRequest = async (messages: BaseMessage[]) => {
  const images = collectImages(messages)
  // The count cap alone excludes everything before this window. Only stat
  // candidates and never read bytes for images excluded by either budget.
  const candidates = images.slice(-MAX_RETAINED_IMAGES)
  await Promise.all(
    candidates.map(async (image) => {
      if (!image.prefix) return
      try {
        const stat = await fs.stat(image.path)
        if (!stat.isFile()) image.omitted = 'unavailable'
        image.size = stat.size
        image.inlineBytes = encodedBytes(image.prefix, stat.size)
      } catch {
        image.omitted = 'unavailable'
      }
    })
  )
  applyBudget(images)
  await Promise.all(candidates.map(loadImage))
  return render(messages, images, true)
}

export const projectMessagesForMainModel = async (
  messages: BaseMessage[]
): Promise<BaseMessage[]> => (await projectMainModelRequest(messages)).messages

export const estimateMessagesForContext = (messages: BaseMessage[]): number => {
  const images = collectImages(messages)
  applyBudget(images)
  return render(messages, images, false).tokenEstimate
}
