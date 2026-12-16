import { isAssistantActivityToolGroup } from '../../../../shared/assistantProcessLiveness'
import type { ChatMessage } from '../../../../shared/types'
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
  | { kind: 'child'; child: SubagentTaskView }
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
  rows: ActivityRow[]
  waitingApproval?: boolean
  waitingInteraction?: boolean
}

export function buildAssistantTimeline(input: {
  messageId: string
  thoughts: AssistantProcessThought[]
  groups: AssistantProcessGroup[]
  inserts?: ChatMessage[]
  waitingApproval?: boolean
  waitingInteraction?: boolean
}) {
  const events: (Boundary | ActivityRow)[] = input.thoughts.map((thought) => ({
    kind: 'decision',
    id: thought.id,
    createdAt: thought.createdAt,
    thought
  }))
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
      events.push({ kind: 'child', id: id + ':' + child.id, createdAt, child })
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
    if (last?.kind === 'activity') last.rows.push(entry)
    else timeline.push({ kind: 'activity', id: entry.id, rows: [entry] })
  }
  if (input.waitingApproval || input.waitingInteraction) {
    const last = timeline.at(-1)
    const activity: ActivityEntry =
      last?.kind === 'activity'
        ? last
        : { kind: 'activity', id: input.messageId + ':approval-wait', rows: [] }
    activity.waitingApproval = input.waitingApproval
    activity.waitingInteraction = input.waitingInteraction
    if (activity !== last) timeline.push(activity)
  }
  return timeline
}
