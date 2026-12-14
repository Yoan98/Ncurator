import type {
  BackgroundTask,
  BackgroundTaskStatus
} from '../../../../shared/workbench/backgroundTasks'
import { presentRunFailureText } from '../../../../shared/llmFailureText'
import { t } from '../../i18n'
import TaskProcessRow from './TaskProcessRow'
import type { AssistantProcessGroup, SubagentTaskView } from './types'

const describeTask = (child: SubagentTaskView, status: BackgroundTaskStatus) => {
  const retry = status === 'running' && child.retry
  if (retry)
    return retry.connection
      ? t(($) => $.workbench.connectionRetrying, {
          value1: `${retry.attempt}/${retry.maxAttempts}`
        })
      : t(($) => $.workbench.subagentRetrying, {
          attempt: retry.attempt,
          maxAttempts: retry.maxAttempts
        })
  return t(($) => $.workbench.backgroundTasks[status])
}

export default function SubagentGroupView({
  group,
  tasksById,
  onOpenTask
}: {
  group: AssistantProcessGroup
  tasksById?: ReadonlyMap<string, BackgroundTask>
  onOpenTask?: (taskId: string) => void
}) {
  return (
    <div
      data-testid="subagent-group"
      className="flex w-full min-w-0 flex-col items-start gap-1.5 [container-type:inline-size]"
    >
      {group.subagents?.map((child) => {
        const { childRunId } = child
        // The foreground run may already be finished when a live child is restored.
        const task = childRunId ? tasksById?.get(childRunId) : undefined
        const status = task?.status ?? (child.status === 'blocked' ? 'failed' : child.status)
        const failed = status === 'failed'
        const result =
          task?.messages.findLast((entry) => entry.kind === 'result')?.text || child.result
        const reason = failed
          ? presentRunFailureText(result) || t(($) => $.common.unknownError)
          : undefined
        return (
          <TaskProcessRow
            key={child.id}
            data-testid="subagent-task"
            data-child-run-id={childRunId}
            data-agent-id={child.agentId}
            data-status={status}
            label={child.name}
            avatarSeed={child.agentId || child.id}
            running={status === 'running'}
            state={describeTask(child, status)}
            detail={
              child.failurePhase === 'startup' && reason
                ? t(($) => $.workbench.startupFailed, { value1: reason })
                : reason
            }
            onClick={childRunId && onOpenTask ? () => onOpenTask(childRunId) : undefined}
          />
        )
      })}
    </div>
  )
}
