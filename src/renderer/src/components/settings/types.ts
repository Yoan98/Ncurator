import type { ReactNode } from 'react'
import type { LLMConfig, WorkspaceIndexJobRecord } from '../../../../shared/types'

export type SettingsSectionValue = 'general' | 'model' | 'workspace' | 'vector' | 'remote'

export type LlmConfigFormValues = Pick<LLMConfig, 'name' | 'providerKind' | 'base_url' | 'api_key'>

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
