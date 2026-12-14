import type { AiArtifactRef, AiRunEvent } from '../types'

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

export type BackgroundProcessEvent = Extract<
  AiRunEvent,
  {
    type:
      | 'assistant_process_thought'
      | 'assistant_process_item_started'
      | 'assistant_process_item_completed'
      | 'assistant_process_item_failed'
      | 'assistant_process_group_started'
      | 'assistant_process_group_completed'
      | 'assistant_process_group_failed'
      | 'terminal_review_started'
      | 'terminal_review_resolved'
      | 'terminal_review_blocked'
  }
>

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
  processEvents?: BackgroundProcessEvent[]
  stream?: { text: string; role: 'answer' | 'thought' }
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
