import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EmbeddingService } from '../../../../../src/main/services/vector/EmbeddingService'
import { ModelService } from '../../../../../src/main/services/model/ModelService'
import type { ModelDownloadProgress } from '../../../../../src/shared/modelSources'
import { TransformersEmbeddingExecutor } from '../../../../../src/main/services/vector/runtime/TransformersEmbeddingExecutor'

const REPO_A = 'jinaai/jina-embeddings-v2-base-zh'
const REPO_B = 'jinaai/jina-embeddings-v2-base-zh-secondary'
const ACTIVE_DOWNLOAD_SNAPSHOT_FILE = '.active-vector-download.json'
let isolatedModelsPath = ''
const resolveSnapshotPath = () => path.join(isolatedModelsPath, ACTIVE_DOWNLOAD_SNAPSHOT_FILE)

beforeEach(async () => {
  isolatedModelsPath = await fs.promises.mkdtemp(
    path.join(os.tmpdir(), 'ncurator-vector-contract-')
  )
  vi.stubEnv('NCURATOR_MODELS_PATH', isolatedModelsPath)
})

afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await fs.promises.rm(isolatedModelsPath, { recursive: true, force: true })
})

const setupDownload = async () => {
  // 以新模块隔离单例和下载快照，不改写服务的私有状态。
  vi.resetModules()
  const { VectorModelDownloadService } = await import(
    '../../../../../src/main/services/model/VectorModelDownloadService'
  )
  const modelService = ModelService.getInstance()
  const embeddingService = new EmbeddingService({
    executor: new TransformersEmbeddingExecutor({ modelsPath: isolatedModelsPath, modelName: REPO_A })
  })
  const service = VectorModelDownloadService.getInstance({ modelService, embeddingService })
  const progressEvents: ModelDownloadProgress[] = []
  const unsubscribe = service.onProgress((event) => progressEvents.push(event))
  const initialize = vi.spyOn(embeddingService, 'initialize')
  const download = vi.spyOn(modelService, 'downloadModel')
  vi.spyOn(modelService, 'isModelDownloaded').mockReturnValue(false)
  const finish = () => {
    unsubscribe()
    expect(initialize).not.toHaveBeenCalled()
    return { progressEvents, activeDownloadAfterFinish: service.getActiveDownload() }
  }
  return { modelService, service, download, finish }
}

const progress = (repoId: string, percent = 42, totalFiles = 3, completedFiles = 1): ModelDownloadProgress => ({
  repoId,
  file: 'onnx/model.onnx',
  status: 'downloading',
  progress: percent,
  totalFiles,
  completedFiles
})

describe('vector model download service', () => {
  it('allows a single active download and reports progress while it runs', async () => {
    const { service, download, finish } = await setupDownload()
    const gate = Promise.withResolvers<void>()
    download.mockImplementation(async (repoId, reporter) => {
      reporter?.(progress(repoId))
      await gate.promise
      return { success: true }
    })

    const firstTask = service.startDownload(REPO_A)
    const secondResult = await service.startDownload(REPO_B)
    gate.resolve()
    const firstResult = await firstTask
    const { progressEvents, activeDownloadAfterFinish } = finish()

    expect(firstResult.success).toBe(true)
    expect(secondResult.success).toBe(false)
    expect(String(secondResult.error || '')).toContain('download already running')
    expect(download).toHaveBeenCalledTimes(1)
    expect(
      progressEvents.some(
        (event) =>
          event.status === 'downloading' &&
          event.progress === 42 &&
          event.file === 'onnx/model.onnx' &&
          event.totalFiles === 3 &&
          event.completedFiles === 1
      )
    ).toBe(true)
    expect(progressEvents.some((event) => event.status === 'completed' && event.progress === 100)).toBe(true)
    expect(activeDownloadAfterFinish).toBeNull()
  })

  it('cancels the active download and removes the model when it is deleted', async () => {
    const { service, modelService, download, finish } = await setupDownload()
    download.mockImplementation(async (repoId, reporter, signal) => {
      if (!signal) throw new Error('下载缺少取消信号')
      reporter?.(progress(repoId))
      return new Promise<never>((_, reject) => {
        const onAbort = () => reject(new Error('download aborted'))
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      })
    })
    const remove = vi.spyOn(modelService, 'deleteModel').mockResolvedValue({ success: true })
    const task = service.startDownload(REPO_A)
    await expect.poll(() => download.mock.calls.length).toBe(1)
    const deleteResult = await service.deleteModel(REPO_A)
    const downloadResult = await task
    const { progressEvents, activeDownloadAfterFinish } = finish()

    expect(deleteResult.success).toBe(true)
    expect(downloadResult.success).toBe(true)
    expect(downloadResult.cancelled).toBe(true)
    expect(download.mock.calls[0]?.[2]?.aborted).toBe(true)
    expect(remove.mock.calls.map(([id]) => id)).toEqual([REPO_A])
    expect(progressEvents.some((event) => event.status === 'cancelled')).toBe(true)
    expect(progressEvents.every((event) => event.status !== 'error')).toBe(true)
    expect(activeDownloadAfterFinish).toBeNull()
  })

  it('resumes a persisted active download on startup and clears the snapshot after completion', async () => {
    const { service, download, finish } = await setupDownload()
    const gate = Promise.withResolvers<void>()
    await fs.promises.writeFile(
      resolveSnapshotPath(),
      JSON.stringify({
        repoId: REPO_A,
        source: 'huggingface-mirror',
        status: 'downloading',
        progress: 18,
        currentFile: 'onnx/model.onnx',
        totalFiles: 4,
        completedFiles: 0,
        updatedAt: Date.now()
      }),
      'utf8'
    )
    download.mockImplementation(async (repoId, reporter) => {
      reporter?.(progress(repoId, 64, 4, 2))
      await gate.promise
      return { success: true }
    })
    await service.initialize()
    await expect.poll(() => download.mock.calls.length).toBe(1)
    const activeDownloadDuringResume = service.getActiveDownload()
    gate.resolve()
    await expect.poll(() => service.getActiveDownload(), { timeout: 5000 }).toBeNull()
    const { progressEvents, activeDownloadAfterFinish } = finish()

    expect(download.mock.calls[0]?.[0]).toBe(REPO_A)
    expect(download.mock.calls[0]?.[3] ?? null).toBe('huggingface-mirror')
    expect(activeDownloadDuringResume?.source).toBe('huggingface-mirror')
    expect(activeDownloadDuringResume?.repoId).toBe(REPO_A)
    expect(
      progressEvents.some(
        (event) =>
          event.status === 'downloading' &&
          event.file === 'onnx/model.onnx' &&
          event.progress === 64
      )
    ).toBe(true)
    expect(activeDownloadAfterFinish).toBeNull()
    expect(fs.existsSync(resolveSnapshotPath())).toBe(false)
  })
})
