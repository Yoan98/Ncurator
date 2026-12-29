import fs from 'fs'
import os from 'os'
import path from 'path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { EmbeddingService } from '../../../../../src/main/services/vector/EmbeddingService'
import { ModelService } from '../../../../../src/main/services/model/ModelService'
import type { ModelDownloadProgress } from '../../../../../src/shared/modelSources'
import { runBackendCase } from '../../../../harness/backend/run-backend-case'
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

describe('unit vector download service contract', () => {
  it('vector-download-single-task-contract', async () => {
    await runBackendCase({
      caseId: 'vector-download-single-task-contract',
      harnessMode: 'tool-real',
      domain: 'unit',
      suite: 'knowledge',
      groups: ['vector'],
      description: '向量模型下载在服务层只允许单任务进行，并对活跃任务持续上报进度字段。',
      fixtures: [],
      runMode: 'single',
      execute: async () => {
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
        expect(download).toHaveBeenCalledTimes(1)
        return { firstResult, secondResult, ...finish() }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(result.firstResult.success === true, {
          name: 'vector-download-primary-task-completes',
          message: '首个下载任务应能在释放后正常完成，作为单任务下载契约的基线。',
          data: result
        })

        runtime.assertThat(
          result.secondResult.success === false &&
            String(result.secondResult.error || '').includes('download already running'),
          {
            name: 'vector-download-rejects-second-task-while-active',
            message: '已有下载任务时，新的下载入口不可继续触发新任务。',
            data: result
          }
        )

        runtime.assertThat(
          result.progressEvents.some(
            (event) =>
              event.status === 'downloading' &&
              event.progress === 42 &&
              event.file === 'onnx/model.onnx' &&
              event.totalFiles === 3 &&
              event.completedFiles === 1
          ),
          {
            name: 'vector-download-contract-keeps-progress-channel-shape',
            message:
              '活跃下载任务应持续上报百分比、当前文件、已完成文件数和总文件数字段。',
            data: result
          }
        )

        runtime.assertThat(
          result.progressEvents.some(
            (event) => event.status === 'completed' && event.progress === 100
          ),
          {
            name: 'vector-download-contract-completes-progress-stream',
            message: '下载完成后，进度事件流应能收敛到完成态，供页面结束下载中状态。',
            data: result
          }
        )

        runtime.assertThat(result.activeDownloadAfterFinish === null, {
          name: 'vector-download-clears-active-snapshot-after-finish',
          message: '下载完成后，后台下载服务不应继续保留活动下载快照。',
          data: result
        })
      }
    })
  })

  it('vector-download-delete-while-active-contract', async () => {
    await runBackendCase({
      caseId: 'vector-download-delete-while-active-contract',
      harnessMode: 'tool-real',
      domain: 'unit',
      suite: 'knowledge',
      groups: ['vector'],
      description:
        '删除下载中的模型时，取消下载并触发文件清理。',
      fixtures: [],
      runMode: 'single',
      execute: async () => {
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
        return {
          downloadResult: await task,
          deleteResult,
          deleteCalls: remove.mock.calls.map(([id]) => id),
          signalAborted: download.mock.calls[0]?.[2]?.aborted === true,
          ...finish()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(result.deleteResult.success === true, {
          name: 'vector-delete-while-active-succeeds',
          message:
            '下载中的模型可以删除。',
          data: result
        })

        runtime.assertThat(
          result.downloadResult.success === true && result.downloadResult.cancelled === true,
          {
            name: 'vector-download-task-converges-to-cancelled',
            message: '被删除中断的下载任务应收敛为取消结果，避免渲染层把取消误判为下载失败。',
            data: result
          }
        )

        runtime.assertThat(
          result.signalAborted &&
            result.deleteCalls.length === 1 &&
            result.deleteCalls[0] === REPO_A,
          {
            name: 'vector-delete-while-active-aborts-and-removes',
            message: '删除应通过 AbortSignal 中断下载引擎，并继续调用模型删除以移除已下载文件。',
            data: result
          }
        )

        runtime.assertThat(
          result.progressEvents.some((event) => event.status === 'cancelled'),
          {
            name: 'vector-delete-while-active-emits-cancelled',
            message: '取消后的进度事件流应发出 cancelled 状态，供页面退出下载中状态而不提示失败。',
            data: result
          }
        )

        runtime.assertThat(
          result.progressEvents.every((event) => event.status !== 'error'),
          {
            name: 'vector-delete-while-active-no-failure-toast',
            message: '取消路径不应下发面向失败的错误事件，保证页面不弹下载失败提示。',
            data: result
          }
        )

        runtime.assertThat(result.activeDownloadAfterFinish === null, {
          name: 'vector-delete-while-active-clears-snapshot',
          message: '删除中断下载后，后台下载服务不应继续保留活动下载快照。',
          data: result
        })
      }
    })
  })

  it('vector-download-startup-resume-contract', async () => {
    await runBackendCase({
      caseId: 'vector-download-startup-resume-contract',
      harnessMode: 'tool-real',
      domain: 'unit',
      suite: 'knowledge',
      groups: ['vector'],
      description:
        'When a persisted active download snapshot exists, vector model startup initialization resumes the download in the background and clears the snapshot after completion.',
      fixtures: [],
      runMode: 'single',
      execute: async () => {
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
        return {
          resumedRepoId: download.mock.calls[0]?.[0] || '',
          resumedSource: download.mock.calls[0]?.[3] ?? null,
          activeDownloadDuringResume,
          ...finish(),
          snapshotExistsAfterFinish: fs.existsSync(resolveSnapshotPath())
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.resumedRepoId === REPO_A &&
            result.resumedSource === 'huggingface-mirror' &&
            result.activeDownloadDuringResume?.source === 'huggingface-mirror',
          {
            name: 'vector-startup-resume-starts-saved-download',
            message:
              'When startup finds a persisted active download snapshot, it should resume the same vector model download in the background.',
            data: result
          }
        )

        runtime.assertThat(
          result.activeDownloadDuringResume?.repoId === REPO_A &&
            result.progressEvents.some(
              (event) =>
                event.status === 'downloading' &&
                event.file === 'onnx/model.onnx' &&
                event.progress === 64
            ),
          {
            name: 'vector-startup-resume-keeps-progress-stream',
            message:
              'A resumed startup download should continue emitting progress for the saved model so the renderer can restore background progress state.',
            data: result
          }
        )

        runtime.assertThat(
          result.activeDownloadAfterFinish === null && result.snapshotExistsAfterFinish === false,
          {
            name: 'vector-startup-resume-clears-snapshot-after-success',
            message:
              'After a resumed download completes, the active snapshot should be cleared so the app does not replay a finished task on the next startup.',
            data: result
          }
        )
      }
    })
  })
})
