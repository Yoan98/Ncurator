import type { AppDistribution } from './appPreferences'

export type ModelSource = 'modelscope' | 'huggingface-mirror' | 'huggingface'

export const MODEL_SOURCES: readonly ModelSource[] = [
  'modelscope',
  'huggingface-mirror',
  'huggingface'
]

export const DEFAULT_MODEL_SOURCE: ModelSource = 'modelscope'

export const isModelSource = (value: unknown): value is ModelSource =>
  typeof value === 'string' && MODEL_SOURCES.includes(value as ModelSource)

export const defaultModelSource = (route: AppDistribution): ModelSource =>
  route === 'international' ? 'huggingface' : 'modelscope'

export type ModelInfo = {
  id: string
  name: string
  description: string
  tags: string[]
  isDownloaded: boolean
}

export type DownloadStatus = 'downloading' | 'completed' | 'error' | 'cancelled'

export type ModelDownloadProgress = {
  repoId: string
  file?: string
  status: DownloadStatus
  progress: number
  totalFiles?: number
  completedFiles?: number
  error?: string
  source?: ModelSource
  failedSource?: ModelSource
}

export type ActiveVectorDownloadSnapshot = {
  repoId: string
  status: 'downloading'
  progress: number
  currentFile: string
  totalFiles: number
  completedFiles: number
  source: ModelSource
  updatedAt: number
}
