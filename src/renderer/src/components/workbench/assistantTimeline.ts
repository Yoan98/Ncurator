import { isAssistantActivityToolGroup } from '../../../../shared/assistantProcessLiveness'
import { activityGroup, type ActivityGroup } from './activityGroup'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import type { AiApprovalBatchItem, ChatMessage } from '../../../../shared/types'
import { isTaskReceipt } from '../../../../shared/workbench/backgroundTasks'
import { presentSubagentGroups } from './subagentPresentation'
import type {
  AssistantProcessGroup,
  AssistantProcessGroupItem,
  AssistantProcessThought,
  SubagentTaskView
} from './types'

export type ActivityRow = { id: string; createdAt: number } & (
  | { kind: 'tool'; item: AssistantProcessGroupItem }
  | { kind: 'child'; child: SubagentTaskView; resume?: boolean }
  | { kind: 'receipt'; message: ChatMessage }
)

type Boundary = { id: string; createdAt: number } & (
  | { kind: 'decision'; thought: AssistantProcessThought }
  | { kind: 'group'; group: AssistantProcessGroup }
  | { kind: 'input'; message: ChatMessage }
)

export type ActivityEntry = {
  kind: 'activity'
  id: string
  category: ActivityGroup
  rows: ActivityRow[]
  pendingId?: string
  consent?: AiApprovalBatchItem['computerUse']
  waitingApproval?: boolean
  waitingInteraction?: boolean
}

export function buildAssistantTimeline(input: {
  messageId: string
  thoughts: AssistantProcessThought[]
  groups: AssistantProcessGroup[]
  inserts?: ChatMessage[]
  tasksById?: ReadonlyMap<string, BackgroundTask>
  pending?: AiApprovalBatchItem[]
  waitingApproval?: boolean
  waitingInteraction?: boolean
}) {
  const events: (Boundary | ActivityRow)[] = input.thoughts.map((thought) => ({
    kind: 'decision',
    id: thought.id,
    createdAt: thought.createdAt,
    thought
  }))
  const assignments = new Map(
    input.groups.flatMap((group) =>
      group.items
        .filter((i) => i.toolName === 'delegate_to_subagent')
        .map((i) => [i.id, i] as const)
    )
  )
  for (const group of presentSubagentGroups(input.groups)) {
    const { id, createdAt, kind } = group
    if (kind === 'finalizing' || kind === 'toolset_loading' || kind === 'thinking') continue
    if (!isAssistantActivityToolGroup(group)) {
      events.push({ kind: 'group', id, createdAt, group })
      continue
    }
    for (const item of group.items) {
      events.push({ kind: 'tool', id: item.id, createdAt: item.createdAt, item })
    }
    for (const child of group.subagents ?? []) {
      const dispatch = assignments.get(child.toolCallId)
      const agents = (dispatch?.input as { agents?: { agentId?: string }[] } | undefined)?.agents
      const resume = Boolean(
        child.agentId && Array.isArray(agents) && agents.some((a) => a?.agentId === child.agentId)
      )
      events.push({
        kind: 'child',
        id: id + ':' + child.id,
        createdAt: dispatch?.createdAt ?? createdAt,
        child,
        resume
      })
    }
  }
  for (const message of input.inserts ?? []) {
    events.push({
      kind: isTaskReceipt(message) ? 'receipt' : 'input',
      id: message.id,
      createdAt: message.processAnchor?.at ?? message.timestamp,
      message
    })
  }

  // Sort individual calls before grouping so a late result never moves an earlier call.
  const timeline: (Boundary | ActivityEntry)[] = []
  for (const entry of events.sort((a, b) => a.createdAt - b.createdAt)) {
    if (entry.kind === 'input' || entry.kind === 'decision' || entry.kind === 'group') {
      timeline.push(entry)
      continue
    }
    const last = timeline.at(-1)
    const category = activityGroup(entry, input.tasksById)
    if (last?.kind === 'activity' && last.category === category && category !== 'ask_user_question')
      last.rows.push(entry)
    else timeline.push({ kind: 'activity', id: entry.id, category, rows: [entry] })
  }
  if (input.waitingApproval || input.waitingInteraction) {
    const request = input.pending?.[0]
    const consent = request?.computerUse
    const category = input.waitingApproval
      ? consent
        ? 'computer-use'
        : 'terminal'
      : 'ask_user_question'
    const id = request?.originToolCallId ?? request?.itemId
    const existing = timeline.findLast(
      (e) =>
        e.kind === 'activity' &&
        e.category === category &&
        e.rows.some(
          (r) => r.kind === 'tool' && (id ? r.item.id === id : !r.item.interaction?.answers)
        )
    )
    const activity: ActivityEntry =
      existing?.kind === 'activity'
        ? existing
        : {
            kind: 'activity',
            id: input.messageId + ':approval-wait',
            category,
            rows: []
          }
    activity.waitingApproval = input.waitingApproval
    activity.waitingInteraction = input.waitingInteraction
    activity.consent = consent
    activity.pendingId = id
    if (!existing) timeline.push(activity)
  }
  return timeline
}
