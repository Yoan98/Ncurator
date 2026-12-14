import { JINA_REPO, QWEN_REPO } from '../../../shared/embeddingModels'
import { getAppRuntime } from '../app/AppRuntime'
import fs from 'fs'
import path from 'path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'
import { defaultModelSource, type ModelSource } from '../../../shared/modelSources'
import { getModelsPath } from '../../utils/paths'

const HF_ENDPOINT = 'https://hf-mirror.com'
const MODELSCOPE_ENDPOINT = 'https://www.modelscope.cn'
const MODELSCOPE_REVISION = 'master'
const MODELSCOPE_ENDPOINT_ENV = 'NCURATOR_MODELSCOPE_ENDPOINT'
const HF_ENDPOINT_ENV = 'NCURATOR_HF_MIRROR_ENDPOINT'
const DOWNLOAD_LOCK_POLL_MS = 1000
const DOWNLOAD_LOCK_STALE_MS = 1000 * 60 * 60
const DOWNLOAD_LOCK_METADATA_FILE = 'owner.json'
const DOWNLOAD_STATE_FILE = '.download-state.json'
const DOWNLOAD_COMPLETE_FILE = '.download-complete.json'
const DOWNLOAD_RETRY_BASE_MS = 2000
const METADATA_FETCH_MAX_ATTEMPTS = 3
const FILE_DOWNLOAD_MAX_ATTEMPTS = 6
const METADATA_FETCH_TIMEOUT_MS = 30_000
const FILE_FETCH_TIMEOUT_MS = 300_000
const getErrorMessage = (error: unknown): string =>
  error instanceof Error ? error.message : String(error)

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>((resolve) => setTimeout(resolve, ms))
}

type ModelDefinition = {
  id: string
  name: string
  description: string
  tags: string[]
  requiredFiles?: readonly string[]
  downloadFiles?: readonly string[]
}

type ModelDownloadState = {
  repoId: string
  files: string[]
  completedFiles: string[]
  updatedAt: number
}

const qwenFiles = [
  'config.json',
  'special_tokens_map.json',
  'tokenizer.json',
  'tokenizer_config.json',
  'onnx/model_int8.onnx'
]
const MODEL_DEFINITIONS: readonly ModelDefinition[] = [
  {
    id: JINA_REPO,
    name: 'Jina Embeddings v2 Base ZH',
    description: '适合以中文为主的资料，也支持英文',
    tags: ['644 MB'],
    requiredFiles: [
      '1_Pooling/config.json',
      'config.json',
      'config_sentence_transformers.json',
      'merges.txt',
      'modules.json',
      'onnx/model.onnx',
      'sentence_bert_config.json',
      'special_tokens_map.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'vocab.json'
    ],
    downloadFiles: [
      '1_Pooling/config.json',
      'config.json',
      'config_sentence_transformers.json',
      'merges.txt',
      'modules.json',
      'onnx/model.onnx',
      'sentence_bert_config.json',
      'special_tokens_map.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'vocab.json'
    ]
  },
  {
    id: QWEN_REPO,
    name: 'Qwen3-Embedding-0.6B',
    description: '适合中英文混合资料，支持跨语言搜索',
    tags: ['625 MB'],
    requiredFiles: qwenFiles,
    downloadFiles: qwenFiles
  }
]

export type ModelDownloadProgress = {
  repoId: string
  file?: string
  status: 'downloading' | 'completed' | 'error' | 'cancelled'
  progress: number
  totalFiles?: number
  completedFiles?: number
  error?: string
  source?: ModelSource
  failedSource?: ModelSource
}

export type ModelDownloadProgressReporter = (event: ModelDownloadProgress) => void

export class ModelDownloadError extends Error {
  readonly source: ModelSource

  constructor(message: string, source: ModelSource) {
    super(message)
    this.name = 'ModelDownloadError'
    this.source = source
  }
}

export interface ModelInfo {
  id: string
  name: string
  description: string
  tags: string[]
  isDownloaded: boolean
}

export class ModelService {
  private static instance: ModelService

  private constructor() {}

  public static getInstance(): ModelService {
    if (!ModelService.instance) {
      ModelService.instance = new ModelService()
    }
    return ModelService.instance
  }

  private getModelDefinition(repoId: string): ModelDefinition | undefined {
    return MODEL_DEFINITIONS.find((model) => model.id === repoId)
  }

  private resolveModelPath(repoId: string): string {
    return path.join(getModelsPath(), repoId)
  }

  private resolveDownloadLockPath(repoId: string): string {
    return path.join(getModelsPath(), `${repoId.replaceAll('/', '__')}.download.lock`)
  }

  private resolveDownloadStatePath(repoId: string): string {
    return path.join(this.resolveModelPath(repoId), DOWNLOAD_STATE_FILE)
  }

  private resolveDownloadCompletePath(repoId: string): string {
    return path.join(this.resolveModelPath(repoId), DOWNLOAD_COMPLETE_FILE)
  }

  private isModelDownloadedAtPath(repoId: string, modelPath: string): boolean {
    if (fs.existsSync(path.join(modelPath, DOWNLOAD_STATE_FILE))) return false
    if (!fs.existsSync(modelPath) || !fs.statSync(modelPath).isDirectory()) {
      return false
    }

    const definition = this.getModelDefinition(repoId)
    const completedState = this.readJsonFileSync<{
      files?: string[]
    }>(path.join(modelPath, DOWNLOAD_COMPLETE_FILE))

    if (Array.isArray(completedState?.files) && completedState.files.length > 0) {
      const completionFilesReady = completedState.files.every((file) =>
        this.hasNonEmptyFile(path.join(modelPath, file))
      )
      if (!completionFilesReady) {
        return false
      }
      if (definition?.requiredFiles && definition.requiredFiles.length > 0) {
        return definition.requiredFiles.every((file) =>
          this.hasNonEmptyFile(path.join(modelPath, file))
        )
      }
      return true
    }

    if (definition?.requiredFiles && definition.requiredFiles.length > 0) {
      return definition.requiredFiles.every((file) =>
        this.hasNonEmptyFile(path.join(modelPath, file))
      )
    }

    return fs.readdirSync(modelPath).length > 0
  }

  private hasNonEmptyFile(filePath: string): boolean {
    try {
      const stats = fs.statSync(filePath)
      return stats.isFile() && stats.size > 0
    } catch {
      return false
    }
  }

  private readJsonFileSync<TValue>(filePath: string): TValue | null {
    try {
      return JSON.parse(fs.readFileSync(filePath, 'utf8')) as TValue
    } catch {
      return null
    }
  }

  private async readJsonFile<TValue>(filePath: string): Promise<TValue | null> {
    try {
      const raw = await fs.promises.readFile(filePath, 'utf8')
      return JSON.parse(raw) as TValue
    } catch {
      return null
    }
  }

  private async writeDownloadState(repoId: string, state: ModelDownloadState): Promise<void> {
    await fs.promises.writeFile(
      this.resolveDownloadStatePath(repoId),
      JSON.stringify(state, null, 2),
      'utf8'
    )
  }

  private async markDownloadComplete(repoId: string, files: string[]): Promise<void> {
    await fs.promises.writeFile(
      this.resolveDownloadCompletePath(repoId),
      JSON.stringify(
        {
          repoId,
          files,
          completedAt: Date.now()
        },
        null,
        2
      ),
      'utf8'
    )
    await fs.promises.rm(this.resolveDownloadStatePath(repoId), { force: true })
  }

  private isLargeModelArtifact(filename: string): boolean {
    return (
      filename.endsWith('.safetensors') || filename.endsWith('.bin') || filename.endsWith('.onnx')
    )
  }

  private async fetchWithTimeout(
    url: string,
    timeoutMs: number,
    init: RequestInit = {},
    signal?: AbortSignal
  ): Promise<Response> {
    const controller = new AbortController()
    const abortFromSignal = (): void => {
      controller.abort()
    }
    signal?.addEventListener('abort', abortFromSignal, { once: true })
    const timeout = setTimeout(() => {
      controller.abort()
    }, timeoutMs)

    try {
      if (signal?.aborted) {
        controller.abort()
      }
      return await fetch(url, {
        ...init,
        signal: controller.signal
      })
    } finally {
      clearTimeout(timeout)
      signal?.removeEventListener('abort', abortFromSignal)
    }
  }

  private async fetchJsonWithRetry<TValue>(
    url: string,
    attempts: number,
    signal?: AbortSignal
  ): Promise<TValue> {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      if (signal?.aborted) {
        throw new Error('download aborted')
      }
      try {
        const response = await this.fetchWithTimeout(url, METADATA_FETCH_TIMEOUT_MS, {}, signal)
        if (!response.ok) {
          throw new Error(`Failed to fetch metadata: ${response.status} ${response.statusText}`)
        }
        return (await response.json()) as TValue
      } catch (error: unknown) {
        if (signal?.aborted) {
          throw error
        }
        if (attempt === attempts) {
          throw error
        }
        console.warn(
          `[ModelService] Metadata fetch attempt ${String(attempt)} failed for ${url}: ${getErrorMessage(error)}`
        )
        await sleep(DOWNLOAD_RETRY_BASE_MS * attempt)
      }
    }

    throw new Error(`metadata fetch failed for ${url}`)
  }

  private async downloadFileWithRetry(
    url: string,
    destPath: string,
    onProgress: (progress: number) => void,
    signal?: AbortSignal
  ): Promise<void> {
    for (let attempt = 1; attempt <= FILE_DOWNLOAD_MAX_ATTEMPTS; attempt += 1) {
      if (signal?.aborted) {
        throw new Error('download aborted')
      }
      try {
        await this.downloadFile(url, destPath, onProgress, signal)
        return
      } catch (error: unknown) {
        if (signal?.aborted) {
          throw error
        }
        if (attempt === FILE_DOWNLOAD_MAX_ATTEMPTS) {
          throw error
        }
        console.warn(
          `[ModelService] File download attempt ${String(attempt)} failed for ${url}: ${getErrorMessage(error)}`
        )
        await sleep(DOWNLOAD_RETRY_BASE_MS * attempt)
      }
    }
  }

  private resolveFilesToDownload(repoId: string, siblingNames: Set<string>): string[] {
    const definition = this.getModelDefinition(repoId)
    const requestedFiles = definition?.downloadFiles

    if (!requestedFiles || requestedFiles.length === 0) {
      return Array.from(siblingNames)
    }

    const missingFiles = requestedFiles.filter((filename) => !siblingNames.has(filename))
    if (missingFiles.length > 0) {
      throw new Error(
        `model metadata missing required download files for ${repoId}: ${missingFiles.join(', ')}`
      )
    }

    return [...requestedFiles]
  }

  private resolveSourceEndpoint(source: ModelSource): string {
    if (source === 'modelscope') {
      return String(process.env[MODELSCOPE_ENDPOINT_ENV] || '').trim() || MODELSCOPE_ENDPOINT
    }
    if (source === 'huggingface') return 'https://huggingface.co'
    return String(process.env[HF_ENDPOINT_ENV] || '').trim() || HF_ENDPOINT
  }

  private async fetchModelFileNames(
    repoId: string,
    source: ModelSource,
    signal?: AbortSignal
  ): Promise<string[]> {
    if (source === 'modelscope') {
      const endpoint = this.resolveSourceEndpoint('modelscope')
      const url = `${endpoint}/api/v1/models/${repoId}/repo/files?Revision=${MODELSCOPE_REVISION}&Recursive=true`
      const payload = await this.fetchJsonWithRetry<{
        Data?: {
          Files?: Array<{ Path?: string; Type?: string }>
        }
      }>(url, METADATA_FETCH_MAX_ATTEMPTS, signal)
      return (payload.Data?.Files || [])
        .filter((file) => file.Type === 'blob' && typeof file.Path === 'string' && file.Path)
        .map((file) => String(file.Path))
    }

    const endpoint = this.resolveSourceEndpoint(source)
    const url = `${endpoint}/api/models/${repoId}`
    const payload = await this.fetchJsonWithRetry<{
      siblings?: Array<{ rfilename?: string }>
    }>(url, METADATA_FETCH_MAX_ATTEMPTS, signal)
    return (payload.siblings || [])
      .map((file) => String(file.rfilename || ''))
      .filter((name) => name.length > 0)
  }

  private resolveFileUrl(repoId: string, filename: string, source: ModelSource): string {
    if (source === 'modelscope') {
      const endpoint = this.resolveSourceEndpoint('modelscope')
      return `${endpoint}/api/v1/models/${repoId}/repo?Revision=${MODELSCOPE_REVISION}&FilePath=${filename}`
    }
    const endpoint = this.resolveSourceEndpoint(source)
    return `${endpoint}/${repoId}/resolve/main/${filename}`
  }

  private async cleanupFailedDownload(repoId: string): Promise<void> {
    await fs.promises.rm(this.resolveModelPath(repoId), { recursive: true, force: true })
    await fs.promises.rm(this.resolveDownloadLockPath(repoId), { recursive: true, force: true })
  }

  private async writeLockMetadata(lockPath: string): Promise<void> {
    await fs.promises.writeFile(
      path.join(lockPath, DOWNLOAD_LOCK_METADATA_FILE),
      JSON.stringify({
        pid: process.pid,
        createdAt: Date.now()
      }),
      'utf8'
    )
  }

  private async readLockMetadata(lockPath: string): Promise<{
    pid: number
    createdAt: number
  } | null> {
    try {
      const raw = await fs.promises.readFile(
        path.join(lockPath, DOWNLOAD_LOCK_METADATA_FILE),
        'utf8'
      )
      const parsed = JSON.parse(raw)
      const pid = Number(parsed.pid)
      const createdAt = Number(parsed.createdAt)
      if (!Number.isFinite(pid) || !Number.isFinite(createdAt)) {
        return null
      }
      return {
        pid,
        createdAt
      }
    } catch {
      return null
    }
  }

  private isProcessAlive(pid: number): boolean {
    try {
      process.kill(pid, 0)
      return true
    } catch {
      return false
    }
  }

  private emitProgress(
    reporter: ModelDownloadProgressReporter | undefined,
    payload: ModelDownloadProgress
  ): void {
    reporter?.(payload)
  }

  public isModelDownloaded(repoId: string): boolean {
    return this.isModelDownloadedAtPath(repoId, this.resolveModelPath(repoId))
  }

  private async acquireDownloadLock(repoId: string): Promise<() => Promise<void>> {
    const lockPath = this.resolveDownloadLockPath(repoId)
    await fs.promises.mkdir(path.dirname(lockPath), { recursive: true })

    while (true) {
      try {
        await fs.promises.mkdir(lockPath)
        await this.writeLockMetadata(lockPath)
        return async () => {
          await fs.promises.rm(lockPath, { recursive: true, force: true })
        }
      } catch (error: unknown) {
        const code = typeof error === 'object' && error && 'code' in error ? String(error.code) : ''
        if (code !== 'EEXIST') {
          throw error
        }

        const metadata = await this.readLockMetadata(lockPath)
        if (metadata && !this.isProcessAlive(metadata.pid)) {
          await fs.promises.rm(lockPath, { recursive: true, force: true })
          continue
        }

        if (metadata && Date.now() - metadata.createdAt > DOWNLOAD_LOCK_STALE_MS) {
          await fs.promises.rm(lockPath, { recursive: true, force: true })
          continue
        }

        if (!metadata) {
          const stats = await fs.promises.stat(lockPath).catch(() => null)
          if (!stats || Date.now() - stats.mtimeMs > DOWNLOAD_LOCK_POLL_MS * 5) {
            await fs.promises.rm(lockPath, { recursive: true, force: true })
            continue
          }
        }

        await sleep(DOWNLOAD_LOCK_POLL_MS)
      }
    }
  }

  public getModels(): ModelInfo[] {
    return MODEL_DEFINITIONS.map((m) => {
      const isDownloaded = this.isModelDownloaded(m.id)
      const description =
        getAppRuntime().locale === 'zh-CN'
          ? m.description
          : m.id === QWEN_REPO
            ? 'For mixed Chinese and English sources and cross-language searches'
            : 'For primarily Chinese sources, with English support'
      return { id: m.id, name: m.name, description, tags: m.tags, isDownloaded }
    })
  }

  public async deleteModel(repoId: string): Promise<{ success: boolean }> {
    await fs.promises.rm(this.resolveModelPath(repoId), { recursive: true, force: true })
    await fs.promises.rm(this.resolveDownloadLockPath(repoId), { recursive: true, force: true })
    return { success: true }
  }

  private async performDownload(
    repoId: string,
    reporter?: ModelDownloadProgressReporter,
    signal?: AbortSignal,
    source: ModelSource = defaultModelSource(getAppRuntime().serviceRoute)
  ): Promise<{ success: boolean }> {
    const modelPath = this.resolveModelPath(repoId)

    if (!fs.existsSync(modelPath)) {
      fs.mkdirSync(modelPath, { recursive: true })
    }

    try {
      console.log(`[ModelService] Starting download for ${repoId} (source=${source})`)

      const siblingNames = new Set(await this.fetchModelFileNames(repoId, source, signal))
      const filesToDownload = this.resolveFilesToDownload(repoId, siblingNames)
      const persistedState =
        (await this.readJsonFile<ModelDownloadState>(this.resolveDownloadStatePath(repoId))) || null
      const completedSet = new Set(
        (persistedState?.completedFiles || []).filter((filename) =>
          filesToDownload.includes(filename)
        )
      )

      console.log(`[ModelService] Found ${filesToDownload.length} files to download`)

      let completedFiles = 0
      const totalFiles = filesToDownload.length

      for (const filename of filesToDownload) {
        if (signal?.aborted) {
          throw new Error('download aborted')
        }

        const fileUrl = this.resolveFileUrl(repoId, filename, source)
        const filePath = path.join(modelPath, filename)
        const fileDir = path.dirname(filePath)

        if (!fs.existsSync(fileDir)) {
          fs.mkdirSync(fileDir, { recursive: true })
        }

        const reusableExistingFile =
          completedSet.has(filename) ||
          (!this.isLargeModelArtifact(filename) && this.hasNonEmptyFile(filePath))

        if (reusableExistingFile && this.hasNonEmptyFile(filePath)) {
          completedSet.add(filename)
          completedFiles += 1
          continue
        }

        console.log(`[ModelService] Downloading ${filename}...`)

        const baseProgress = Math.round((completedFiles / totalFiles) * 100)
        this.emitProgress(reporter, {
          repoId,
          file: filename,
          status: 'downloading',
          progress: baseProgress,
          totalFiles,
          completedFiles,
          source
        })

        let lastProgress = baseProgress
        await this.downloadFileWithRetry(
          fileUrl,
          filePath,
          (fileProgress) => {
            const boundedFileProgress = Math.min(1, Math.max(0, fileProgress))
            const nextProgress = Math.min(
              99,
              Math.max(
                baseProgress,
                Math.round(((completedFiles + boundedFileProgress) / totalFiles) * 100)
              )
            )
            if (nextProgress === lastProgress) {
              return
            }
            lastProgress = nextProgress
            this.emitProgress(reporter, {
              repoId,
              file: filename,
              status: 'downloading',
              progress: nextProgress,
              totalFiles,
              completedFiles,
              source
            })
          },
          signal
        )

        completedSet.add(filename)
        completedFiles++
        await this.writeDownloadState(repoId, {
          repoId,
          files: filesToDownload,
          completedFiles: [...completedSet],
          updatedAt: Date.now()
        })

        this.emitProgress(reporter, {
          repoId,
          file: filename,
          status: 'downloading',
          progress: Math.round((completedFiles / totalFiles) * 100),
          totalFiles,
          completedFiles,
          source
        })
      }

      await this.markDownloadComplete(repoId, filesToDownload)

      console.log(`[ModelService] Download complete for ${repoId}`)
      this.emitProgress(reporter, {
        repoId,
        status: 'completed',
        progress: 100,
        source
      })

      return { success: true }
    } catch (error: unknown) {
      console.error(`[ModelService] Download error for ${repoId} (source=${source}):`, error)
      if (!signal?.aborted) {
        await this.cleanupFailedDownload(repoId)
      }
      if (signal?.aborted) {
        this.emitProgress(reporter, {
          repoId,
          status: 'cancelled',
          progress: 0,
          source
        })
      } else {
        this.emitProgress(reporter, {
          repoId,
          status: 'error',
          progress: 0,
          error: getErrorMessage(error),
          source,
          failedSource: source
        })
      }
      throw error
    }
  }

  public async downloadModel(
    repoId: string,
    reporter?: ModelDownloadProgressReporter,
    signal?: AbortSignal,
    source: ModelSource = defaultModelSource(getAppRuntime().serviceRoute)
  ): Promise<{ success: boolean }> {
    const releaseLock = await this.acquireDownloadLock(repoId)
    try {
      if (this.isModelDownloaded(repoId)) {
        this.emitProgress(reporter, {
          repoId,
          status: 'completed',
          progress: 100,
          source
        })
        return { success: true }
      }

      try {
        return await this.performDownload(repoId, reporter, signal, source)
      } catch (error: unknown) {
        if (signal?.aborted || error instanceof ModelDownloadError) {
          throw error
        }
        throw new ModelDownloadError(getErrorMessage(error), source)
      }
    } finally {
      await releaseLock()
    }
  }

  private async downloadFile(
    url: string,
    destPath: string,
    onProgress: (progress: number) => void,
    signal?: AbortSignal
  ) {
    const tempPath = `${destPath}.part`
    const existingPartialBytes = this.hasNonEmptyFile(tempPath) ? fs.statSync(tempPath).size : 0

    const controller = new AbortController()
    const abortFromSignal = (): void => {
      controller.abort()
    }
    signal?.addEventListener('abort', abortFromSignal, { once: true })
    const headerTimeout = setTimeout(() => {
      controller.abort()
    }, FILE_FETCH_TIMEOUT_MS)

    let fileStream: fs.WriteStream | null = null
    try {
      if (signal?.aborted) {
        controller.abort()
      }
      const response = await fetch(url, {
        headers:
          existingPartialBytes > 0
            ? {
                Range: `bytes=${String(existingPartialBytes)}-`
              }
            : undefined,
        signal: controller.signal
      })
      clearTimeout(headerTimeout)

      if (response.status !== 200 && response.status !== 206) {
        throw new Error(`Failed to download ${url}: ${response.status} ${response.statusText}`)
      }
      if (!response.body) throw new Error(`No body in response for ${url}`)

      let fileStartBytes = 0
      let fileFlags: 'w' | 'a' = 'w'
      if (existingPartialBytes > 0 && response.status === 206) {
        fileStartBytes = existingPartialBytes
        fileFlags = 'a'
      } else if (existingPartialBytes > 0) {
        await fs.promises.rm(tempPath, { force: true })
      }

      fileStream = fs.createWriteStream(tempPath, { flags: fileFlags })
      const chunkLength = +(response.headers.get('Content-Length') || 0)
      const totalLength = chunkLength > 0 ? fileStartBytes + chunkLength : 0
      let receivedLength = fileStartBytes

      const source = Readable.fromWeb(response.body as NodeReadableStream<Uint8Array>)
      const progressStream = new Transform({
        transform(chunk, _encoding, callback) {
          receivedLength += Buffer.byteLength(chunk)
          if (totalLength > 0) {
            onProgress(receivedLength / totalLength)
          }
          callback(null, chunk)
        }
      })
      await pipeline(source, progressStream, fileStream)
      fileStream = null
      await fs.promises.rename(tempPath, destPath)
    } catch (error: unknown) {
      fileStream?.destroy()
      throw error
    } finally {
      clearTimeout(headerTimeout)
      signal?.removeEventListener('abort', abortFromSignal)
    }
  }
}
