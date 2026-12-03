import fs from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createCanvas, loadImage } from '@napi-rs/canvas'
import {
  currentDomesticDesktopAccount,
  DesktopAccountError
} from '../../../../officialApi/desktopAccount'
import { imageRequestId, requestManagedImage } from '../../../../officialApi/managedImage'
import { recordCreatedMedia } from '../../../fileChanges/recordCreatedMedia'
import type { AiRunContext } from '../../../types'
import type { JsonObject } from '../../../../../../shared/types'
import type { GenerateImageInput } from './toolSpec'

const maxReferenceBytes = 30 * 1024 * 1024

export async function inspectImage(bytes: Buffer, checkAlpha: boolean) {
  const format = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    ? 'png'
    : bytes.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      ? 'jpeg'
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
        ? 'webp'
        : null
  if (!format) throw new Error('图片必须为有效的 PNG、JPEG 或 WebP 文件。')
  const image = await loadImage(bytes).catch(() => {
    throw new Error('图片解码失败。')
  })
  let hasTransparency = false
  if (checkAlpha && format === 'png') {
    // Scan strips to avoid keeping a second full RGBA copy of the decoded image.
    const block = Math.min(64, image.height)
    const context = createCanvas(image.width, block).getContext('2d')
    for (let y = 0; y < image.height && !hasTransparency; y += block) {
      const height = Math.min(block, image.height - y)
      context.clearRect(0, 0, image.width, block)
      context.drawImage(image, 0, y, image.width, height, 0, 0, image.width, height)
      const { data } = context.getImageData(0, 0, image.width, height)
      for (let i = 3; i < data.length; i += 4) {
        if (data[i] < 255) {
          hasTransparency = true
          break
        }
      }
    }
  }
  return { format, width: image.width, height: image.height, hasTransparency }
}

export function checkImageRequest(args: GenerateImageInput) {
  if (!path.isAbsolute(args.outputPath)) throw new Error('outputPath 须为本地绝对路径。')
  const ext = path.extname(args.outputPath).toLowerCase()
  const format = ext === '.png' ? 'png' : ext === '.jpeg' || ext === '.jpg' ? 'jpeg' : null
  if (!format) throw new Error('outputPath 须以 .png、.jpg 或 .jpeg 结尾。')
  if (args.transparent && format !== 'png') throw new Error('透明背景须使用 .png 输出路径。')
  return format
}

async function referenceImages(paths: string[], signal: AbortSignal) {
  const result: string[] = []
  let referenceBytes = 0
  for (const reference of paths) {
    signal.throwIfAborted()
    if (!path.isAbsolute(reference)) throw new Error('参考图须使用本地绝对路径。')
    const stat = await fs.lstat(reference)
    if (!stat.isFile() || stat.size > maxReferenceBytes)
      throw new Error('参考图须为不超过 30 MiB 的普通文件。')
    referenceBytes += stat.size
    if ((referenceBytes * 4) / 3 > 48 * 1024 * 1024)
      throw new Error('参考图总量过大，请压缩后再使用。')
    const bytes = await fs.readFile(reference, { signal })
    const { format } = await inspectImage(bytes, false)
    result.push(`data:image/${format};base64,${bytes.toString('base64')}`)
  }
  return result
}

async function download(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal, redirect: 'error', cache: 'no-store' })
  const max = 96 * 1024 * 1024
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > max) {
    await response.body?.cancel()
    throw new Error('图片下载失败。')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) return Buffer.concat(chunks, size)
      size += value.byteLength
      if (size > max) throw new Error('下载的图片过大。')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => undefined)
  }
}

export async function generateImage(
  ctx: AiRunContext,
  args: GenerateImageInput,
  toolCallId: string
): Promise<JsonObject> {
  let account
  try {
    account = currentDomesticDesktopAccount()
    if (account.getSnapshot().status !== 'signed_in') throw new DesktopAccountError('invalid_grant')
  } catch (error) {
    if (error instanceof DesktopAccountError && error.code === 'invalid_grant')
      throw new Error('请提示用户登录后才能使用')
    throw error
  }
  const scope = account.managedCallScope()
  const format = checkImageRequest(args)
  ctx.acquireFile(args.outputPath)
  const signal = AbortSignal.any([
    scope.session,
    AbortSignal.timeout(300_000),
    ...(ctx.abortSignal ? [ctx.abortSignal] : [])
  ])
  const requestId = imageRequestId(ctx.runId, toolCallId)
  const references = await referenceImages(args.referencePaths ?? [], signal)
  const dir = path.dirname(args.outputPath)
  await fs.mkdir(dir, { recursive: true })
  const exists = await fs.lstat(args.outputPath).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error
  })
  if (exists) throw new Error('输出文件已存在，请改用新的文件名。')
  const partial = path.join(dir, '.ncurator-' + randomUUID() + '.part')
  const file = await fs.open(partial, 'wx', 0o600)
  let generated = false
  let saved = false
  try {
    // Verify that this filesystem supports the exclusive commit before the provider charges.
    const probe = partial + '.link'
    await fs.link(partial, probe).catch(() => {
      throw new Error('当前目录无法安全保存新图片，请选择其他输出目录。')
    })
    await fs.unlink(probe)
    const image = await requestManagedImage(
      scope,
      requestId,
      {
        prompt: args.prompt,
        size: args.size,
        outputFormat: format,
        transparent: args.transparent,
        ...(references.length && { referenceImages: references })
      },
      signal
    )
    generated = true
    const bytes = await download(image.url, signal).catch((error) => {
      if (signal.aborted) throw error
      return download(image.url, signal)
    })
    const decoded = await inspectImage(bytes, !!args.transparent)
    if (
      image.format !== format ||
      decoded.format !== format ||
      decoded.width !== image.width ||
      decoded.height !== image.height
    )
      throw new Error('成品格式或服务端返回的尺寸与文件不一致。')
    if (args.transparent && !decoded.hasTransparency) throw new Error('成品没有透明像素。')
    await file.writeFile(bytes, { signal })
    await file.close()
    signal.throwIfAborted()
    scope.assertCurrent()
    await fs.link(partial, args.outputPath)
    saved = true
    await recordCreatedMedia(ctx, args.outputPath, 'image', bytes)
    const actualSize = `${decoded.width}x${decoded.height}`
    return args.size && args.size !== actualSize ? { actualSize } : {}
  } catch (error) {
    if (error instanceof DesktopAccountError && error.code === 'invalid_grant')
      throw new Error('请提示用户登录后才能使用')
    if (!generated) throw error
    const detail = error instanceof Error ? error.message : '图片交付失败。'
    throw new Error(
      `${saved ? '图片已保存至 ' + args.outputPath + '，交付记录未完成' : '模型已生成图片，校验或保存失败'}（请求号 ${requestId}）。${detail}`
    )
  } finally {
    await file.close()
    await fs.rm(partial, { force: true })
  }
}
