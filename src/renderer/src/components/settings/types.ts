import type { ReactNode } from 'react'
import type { ModelSource } from '../../../../shared/modelSources'
import type { LLMConfig, WorkspaceIndexJobRecord } from '../../../../shared/types'

export type SettingsSectionValue = 'general' | 'model' | 'workspace' | 'vector' | 'remote'

export type LlmConfigFormValues = Pick<LLMConfig, 'name' | 'providerKind' | 'base_url' | 'api_key'>

export type WorkspaceTreeNode = {
  key: string
  title: ReactNode
  children?: WorkspaceTreeNode[]
}

export type WorkspaceJobMap = Record<string, WorkspaceIndexJobRecord | undefined>
export type SettingsSectionMeta = {
  value: SettingsSectionValue
  label: string
  title: string
  description: string
  path: string
  icon: ReactNode
}

export type StatusBadgeVisual = {
  label: string
  className: string
  tooltip: string
  icon: ReactNode
}

export type ModelInfo = {
  id: string
  name: string
  description: string
  tags: string[]
  isDownloaded: boolean
}

export type DownloadStatus = 'downloading' | 'completed' | 'error' | 'cancelled'

export type DownloadProgressPayload = {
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

export type ActiveDownloadSnapshot = {
  repoId: string
  status: 'downloading'
  progress: number
  currentFile: string
  totalFiles: number
  completedFiles: number
  source: ModelSource
  updatedAt: number
}
