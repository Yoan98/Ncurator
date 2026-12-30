import { useMemo, useState, type ReactNode } from 'react'
import type { ChatMessage } from '../../../../shared/types'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { conversationProcessState, projectConversationProcesses } from './conversationProcesses'
import type { AssistantTurnViewModel } from './types'

export function useConversationProcesses(
  messages: ChatMessage[],
  turns: Record<string, AssistantTurnViewModel>,
  tasksById: ReadonlyMap<string, BackgroundTask>
) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const projection = useMemo(
    () => projectConversationProcesses(messages, turns, tasksById),
    [messages, turns, tasksById]
  )

  return {
    byMessage: projection.byMessage,
    anchored: projection.anchored,
    isReceiptVisible(item: ChatMessage) {
      const task = item.inputTaskId ? tasksById.get(item.inputTaskId) : undefined
      const group = projection.receiptGroup(item, task)
      return !group || conversationProcessState(group, expanded).expanded
    },
    forMessage(item: ChatMessage, renderInput: (item: ChatMessage) => ReactNode) {
      const group = projection.byMessage.get(item.id)
      if (!group) return undefined
      const runId = turns[item.id]?.runId || item.runId || item.id
      const state = conversationProcessState(group, expanded)
      return {
        showHeader: group.firstId === item.id,
        retained: group.retained,
        expanded: state.expanded,
        startedAt: group.startedAt,
        finishedAt: group.finishedAt,
        inputs: projection.inputs.get(runId),
        renderInput,
        toggle: () =>
          setExpanded((previous) => ({
            ...previous,
            [state.key]: !conversationProcessState(group, previous).expanded
          }))
      }
    }
  }
}
