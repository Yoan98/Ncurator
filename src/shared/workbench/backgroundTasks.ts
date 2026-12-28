import type {
  AiArtifactRef,
  AiRunEvent,
  ChatMessage,
  ChatMessageLogEntry,
  ChatMessageLogInput,
  SubagentTaskStatus
} from '../types'

export type BackgroundTaskKind = 'terminal' | 'subagent'
export type BackgroundTaskStatus =
  | 'queued'
  | 'running'
  | 'waiting_approval'
  | 'terminating'
  | 'completed'
  | 'failed'
  | 'cancelled'
  | 'interrupted'

export const isBackgroundTaskActive = (status: BackgroundTaskStatus | SubagentTaskStatus): boolean =>
  status === 'queued' ||
  status === 'running' ||
  status === 'waiting_approval' ||
  status === 'terminating'

type BackgroundTaskMessage = {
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
  /** Originating terminal_run call, scoped to runId. */
  toolCallId?: string
  kind: BackgroundTaskKind
  name: string
  tty?: boolean
  description?: string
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

export type BackgroundTaskRequest = {
  partnerId: string
  taskId: string
  action?: 'interrupt' | 'close'
}
export type BackgroundOutputRequest = Omit<BackgroundTaskRequest, 'action'> & { offset: number }
export type BackgroundOutputPage = { output: string; nextOffset: number; hasMore: boolean }

export type RunInputSource = {
  kind: 'question_reply' | 'subagent' | 'termination'
  runId: string
  taskId: string
}

export const isLogInput = (entry: ChatMessageLogEntry): entry is ChatMessageLogInput =>
  entry.kind === 'user' || entry.kind === 'task_receipt'

export const isTaskReceipt = (message: Pick<ChatMessage, 'inputSource'>): boolean =>
  message.inputSource === 'subagent' || message.inputSource === 'termination'

export const isUserAuthoredMessage = (message: {
  role: string
  inputSource?: RunInputSource['kind']
}): boolean => message.role === 'user' && !isTaskReceipt(message)
