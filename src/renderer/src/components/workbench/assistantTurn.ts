import {
  isBackgroundTaskActive,
  type BackgroundTask
} from '../../../../shared/workbench/backgroundTasks'
import type { AssistantTurnViewModel } from './types'
import {
  completeAssistantProcessGroups,
  reduceAssistantProcessGroups,
  reduceAssistantProcessThoughts
} from './utils'

export const createAssistantTurn = (messageId: string): AssistantTurnViewModel => ({
  messageId,
  status: 'running',
  runFinished: false,
  isBrainThinking: false,
  processThoughts: [],
  processGroups: [],
  finalAnswerMarkdown: '',
  streamingMarkdown: '',
  streamingRole: 'answer',
  plan: [],
  artifacts: [],
  applyTargets: [],
  waitingApproval: false,
  waitingInteraction: false,
  pendingApprovalItems: [],
  approvalReviews: []
})

export const projectBackgroundTurn = (
  task: Pick<BackgroundTask, 'id' | 'status' | 'messages' | 'processEvents'>
): AssistantTurnViewModel => {
  const turn = createAssistantTurn(task.id)
  turn.runId = task.id
  turn.runFinished = !isBackgroundTaskActive(task.status)
  turn.waitingApproval = task.status === 'waiting_approval'
  for (const event of task.processEvents ?? []) {
    turn.processGroups = reduceAssistantProcessGroups(turn.processGroups, event)
    turn.processThoughts = reduceAssistantProcessThoughts(turn.processThoughts, event)
  }
  const result = task.messages.findLast((item) => item.kind === 'result')?.text || ''
  if (turn.runFinished) {
    turn.status =
      task.status === 'completed'
        ? 'completed'
        : task.status === 'cancelled'
          ? 'cancelled'
          : 'failed'
    turn.processGroups = completeAssistantProcessGroups(
      turn.processGroups,
      turn.status === 'failed' ? 'failed' : 'completed'
    )
    if (turn.status === 'failed') turn.error = result
    else if (turn.status === 'completed') turn.finalAnswerMarkdown = result
  }
  return turn
}
