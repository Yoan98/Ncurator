import { describe, expect, it } from 'vitest'
import {
  ensureEmbeddingReady,
  EMBEDDING_MODEL_NOT_INSTALLED_ERROR
} from '../../../../../src/main/services/vector/ensureEmbeddingReady'
import { EmbeddingService } from '../../../../../src/main/services/vector/EmbeddingService'
import type { EmbeddingExecutor } from '../../../../../src/main/services/vector/runtime/types'
import type { ModelService } from '../../../../../src/main/services/model/ModelService'

const modelService = (downloaded: boolean): ModelService =>
  ({ isModelDownloaded: () => downloaded }) as unknown as ModelService

const readyExecutor = (): EmbeddingExecutor => ({
  initialize: async () => undefined,
  embed: async () => ({ data: Float32Array.from([1, 2]), dims: [1, 2] })
})

describe('embedding readiness gate', () => {
  it('blocks knowledge tools until the local model is fully installed', async () => {
    const service = new EmbeddingService({ executor: readyExecutor(), modelName: 'local-model' })
    await expect(
      ensureEmbeddingReady({ embeddingService: service, modelService: modelService(false) })
    ).rejects.toThrow(EMBEDDING_MODEL_NOT_INSTALLED_ERROR)
    expect(service.getStatus()).toBe('uninitialized')

    await expect(
      ensureEmbeddingReady({ embeddingService: service, modelService: modelService(true) })
    ).resolves.toBeUndefined()
    expect(service.getStatus()).toBe('ready')
  })

  it('does not require a local download for a remote embedding model', async () => {
    const service = new EmbeddingService({ executor: readyExecutor() })
    await service.configure({
      executor: readyExecutor(),
      modelName: 'remote-model',
      identity: 'remote:remote-model',
      kind: 'remote'
    })
    await expect(
      ensureEmbeddingReady({ embeddingService: service, modelService: modelService(false) })
    ).resolves.toBeUndefined()
    expect(service.getStatus()).toBe('ready')
  })

  it('surfaces an initialization failure instead of reporting a ready model', async () => {
    const service = new EmbeddingService({
      executor: {
        initialize: async () => {
          throw new Error('model files are corrupt')
        },
        embed: async () => ({ data: Float32Array.from([1, 2]), dims: [1, 2] })
      },
      modelName: 'local-model'
    })
    await expect(
      ensureEmbeddingReady({ embeddingService: service, modelService: modelService(true) })
    ).rejects.toThrow()
    expect(service.getStatus()).toBe('error')
  })
})
