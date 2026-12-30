import fs from 'node:fs/promises'
import path from 'node:path'
import { HumanMessage } from '@langchain/core/messages'
import { createCanvas } from '@napi-rs/canvas'
import { describe, it } from 'vitest'
import {
  createImageReferenceMessage,
  projectMessagesForMainModel
} from '../../../../../../src/main/services/ai/human/memory/multimodal'
import type { ChatMessageImageRef } from '../../../../../../src/shared/types'
import { createAgentControlToolHarness } from '../../../../../harness/backend/aiToolHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import { TOOL_REAL_LLM_CONFIG_ID } from '../../../../../harness/backend/llmConfig'

type ReadImageResult = {
  message: string
  images: ChatMessageImageRef[]
}

const imageUrls = (message: HumanMessage): string[] =>
  Array.isArray(message.content)
    ? message.content.flatMap((block) => {
        if (!block || typeof block !== 'object' || block.type !== 'image_url') return []
        const imageUrl = block.image_url
        if (!imageUrl || typeof imageUrl !== 'object' || !('url' in imageUrl)) return []
        return [String(imageUrl.url)]
      })
    : []

const imageRef = (pathValue: string, sizeBytes: number): ChatMessageImageRef => ({
  path: pathValue,
  mimeType: 'image/webp',
  sizeBytes,
  width: 100,
  height: 100
})

describe('ai tool agent-control backend', () => {
  it('read-image-multimodal-contract', async () => {
    await runBackendCase({
      caseId: 'read-image-multimodal-contract',
      evaluation: 'EV-AI-TOOL-004',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['agent-control'],
      description: '验证 read_image 复用内容缓存，并把多图按顺序投影到同一个主模型消息。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const firstPath = path.join(runtime.workspaceRoot, 'first.png')
        const duplicatePath = path.join(runtime.workspaceRoot, 'duplicate.png')
        const secondPath = path.join(runtime.workspaceRoot, 'second.png')
        const firstCanvas = createCanvas(16, 12)
        firstCanvas.getContext('2d').fillStyle = '#ff0000'
        firstCanvas.getContext('2d').fillRect(0, 0, 16, 12)
        const secondCanvas = createCanvas(8, 20)
        secondCanvas.getContext('2d').fillStyle = '#0066ff'
        secondCanvas.getContext('2d').fillRect(0, 0, 8, 20)
        const firstBytes = await firstCanvas.encode('png')
        await Promise.all([
          fs.writeFile(firstPath, firstBytes),
          fs.writeFile(duplicatePath, firstBytes),
          fs.writeFile(secondPath, await secondCanvas.encode('png'))
        ])

        await runtime.llmStore.save({
          id: TOOL_REAL_LLM_CONFIG_ID,
          name: 'Read image contract',
          providerKind: 'openai-compatible',
          base_url: 'https://example.test/v1',
          api_key: 'not-used'
        })
        const harness = createAgentControlToolHarness(runtime, { modelName: 'image-contract' })
        const result = await harness.invoke<ReadImageResult>('read_image', {
          paths: [firstPath, duplicatePath, secondPath]
        })
        const persistent = createImageReferenceMessage(result.images)
        const [projected] = await projectMessagesForMainModel([persistent])
        return {
          result,
          persistentContent: JSON.stringify(persistent.content),
          projectedUrls: imageUrls(projected as HumanMessage)
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.result.images.length === 3 &&
            result.result.images[0]?.path === result.result.images[1]?.path &&
            result.result.images[0]?.path !== result.result.images[2]?.path &&
            result.result.images.every((image) =>
              /read_image-cache[\\/][a-f0-9]{64}-v1\.webp$/u.test(image.path.replace(/\\/g, '/'))
            ) &&
            result.projectedUrls.length === 3 &&
            result.projectedUrls.every((url) => url.startsWith('data:image/webp;base64,')) &&
            result.persistentContent.includes('ncurator-image-ref:') &&
            !result.persistentContent.includes(';base64,'),
          {
            name: 'read-image-uses-one-main-model-multimodal-message',
            message:
              'read_image 应复用同内容缓存，持久消息不含 Base64，请求消息按原顺序包含全部图片。',
            data: result
          }
        )
      }
    })
  })

  it('multimodal-image-budget-contract', async () => {
    await runBackendCase({
      caseId: 'multimodal-image-budget-contract',
      evaluation: 'EV-AI-TOOL-004',
      harnessMode: 'tool-real',
      domain: 'ai',
      suite: 'tool',
      groups: ['agent-control'],
      description: '验证图片数量与本地 data URL 体积按稳定批次裁剪，且不修改持久消息。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const countHistory = createImageReferenceMessage(
          Array.from({ length: 49 }, (_, index) =>
            imageRef(`https://example.com/${String(index)}.webp`, 100)
          )
        )
        // Seven real cache entries are just over 6 MiB after encoding. Stale
        // history metadata must not allow the full upload or change cache bytes.
        const source = path.join(runtime.workspaceRoot, 'frame.webp')
        const bytes = Buffer.alloc(700 * 1024, 7)
        await fs.writeFile(source, bytes)
        const byteHistory = createImageReferenceMessage(
          Array.from({ length: 6 }, () => imageRef(source, 1))
        )
        const latest = createImageReferenceMessage([imageRef(source, 1)])
        const persistent = [countHistory, byteHistory, latest]
        const before = JSON.stringify(persistent)
        const [countProjected] = await projectMessagesForMainModel([countHistory])
        const projected = await projectMessagesForMainModel([byteHistory, latest])
        const urls = projected.flatMap((message) => imageUrls(message as HumanMessage))
        const reread = await projectMessagesForMainModel([latest])
        return {
          unchanged: before === JSON.stringify(persistent),
          countUrls: imageUrls(countProjected as HumanMessage),
          canReadAgain: JSON.stringify(countProjected.content).includes(
            '如需再次查看，请调用 read_image'
          ),
          byteCount: urls.length,
          inlineBytes: urls.reduce((sum, url) => sum + Buffer.byteLength(url), 0),
          latestCount: imageUrls(projected[1] as HumanMessage).length,
          unchangedBytes: urls.every(
            (url) => url === 'data:image/webp;base64,' + bytes.toString('base64')
          ),
          rereadCount: imageUrls(reread[0] as HumanMessage).length
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.unchanged &&
            result.countUrls.length === 37 &&
            result.countUrls[0] === 'https://example.com/12.webp' &&
            result.canReadAgain &&
            result.byteCount === 4 &&
            result.inlineBytes <= 6 * 1024 * 1024 &&
            result.latestCount === 1 &&
            result.unchangedBytes &&
            result.rereadCount === 1,
          {
            name: 'multimodal-image-budget-evicts-stable-oldest-batches',
            message: '图片预算应一次裁剪足够多的最旧图片，并保持持久历史不变。',
            data: result
          }
        )
      }
    })
  })
})
