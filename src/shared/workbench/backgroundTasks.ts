import type { AiArtifactRef } from '../types'

export type BackgroundTaskKind = 'terminal' | 'subagent' | 'drawing'
export type BackgroundTaskStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'terminating'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export const isBackgroundTaskActive = (status: BackgroundTaskStatus): boolean =>
  status === 'queued' ||
  status === 'running' ||
  status === 'waiting_approval' ||
  status === 'terminating'

export type BackgroundTaskMessage = {
  id: string
  kind: 'request' | 'progress' | 'result'
  text: string
}

export type BackgroundTask = {
  id: string
  partnerId: string
  runId: string
  ownerRunId: string
  kind: BackgroundTaskKind
  name: string
  avatarSeed?: string
  status: BackgroundTaskStatus
  createdAt: number
  startedAt?: number
  finishedAt?: number
  messages: BackgroundTaskMessage[]
  artifacts?: AiArtifactRef[]
  outputUnavailable?: boolean
}

export type BackgroundTaskRequest = { partnerId: string; taskId: string }
export type BackgroundOutputRequest = BackgroundTaskRequest & { offset: number }
export type BackgroundOutputPage = { output: string; nextOffset: number; hasMore: boolean }

export type RunInputSource = {
  kind: 'question_reply' | 'subagent' | 'drawing' | 'termination'
  runId: string
  taskId: string
}
