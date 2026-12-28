import { HumanMessage, type BaseMessage } from '@langchain/core/messages'
import { normalizeThoughtText } from '../../../../../../shared/thoughtText'
import type { ChatMessageLogEntry, CompactionCheckpoint } from '../../../../../../shared/types'
import { videoFeedbackUserMessage } from '../../memory/videoFeedback'
import { renderReadImageModelResult } from '../../shared/modelToolResultRenderers'

const CURRENT_USER_MARKER = 'ncurator_current_user'
const COMPACTION_USER_MARKER = 'ncurator_compaction_user'
const WORKSPACE_INSTRUCTIONS_MARKER = 'ncurator_workspace_instructions'

export const createCurrentBrainUserMessage = (content: HumanMessage['content']): HumanMessage =>
  new HumanMessage({
    content,
    additional_kwargs: { [CURRENT_USER_MARKER]: true }
  })

export const createCompactedBrainUserMessage = (content: string): HumanMessage =>
  new HumanMessage({
    content,
    additional_kwargs: {
      [COMPACTION_USER_MARKER]: true
    }
  })

export const isCurrentBrainUserMessage = (message: BaseMessage): boolean =>
  message.getType() === 'human' && message.additional_kwargs?.[CURRENT_USER_MARKER] === true

export const isCompactedBrainUserMessage = (message: BaseMessage): boolean =>
  message.getType() === 'human' && message.additional_kwargs?.[COMPACTION_USER_MARKER] === true

export const createWorkspaceInstructionsMessage = (content: string): HumanMessage =>
  new HumanMessage({
    content,
    additional_kwargs: { [WORKSPACE_INSTRUCTIONS_MARKER]: true }
  })

export const isWorkspaceInstructionsMessage = (message: BaseMessage): boolean =>
  message.getType() === 'human' &&
  message.additional_kwargs?.[WORKSPACE_INSTRUCTIONS_MARKER] === true

const formatToolCallArgs = (args: object): string =>
  Object.entries(args)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(', ')

type ToolEntry = Extract<ChatMessageLogEntry, { kind: 'tool' }>

const renderToolMessageLine = (entry: ToolEntry): string => {
  // The transcript already holds exactly the page or preview delivered to the model.
  const text = entry.content.trim()
  const { images } = entry
  if (!images?.length) return `[tool] ${text}`

  // Compare with the complete canonical rendering, including image order. A clipped
  // tool body or a different tool (e.g. CUA) needs the actual paths and dimensions.
  const complete =
    entry.toolName === 'read_image' &&
    text ===
      renderReadImageModelResult({
        toolName: entry.toolName,
        args: {},
        data: { images }
      }).trim()
  const refs = images.map((image, i) => {
    const detail = complete ? '' : `${image.path} ${image.width}x${image.height} ${image.mimeType} `
    return `图${i + 1} ${detail}${image.sizeBytes} B`
  })
  return `[tool] ${text}\n${refs.join('，')}`
}

// Work from logged tool ownership. The main model's synthetic image message
// is transport-only and must never become a second user request in a summary.
export const renderMessagesForCompaction = (
  entries: ChatMessageLogEntry[],
  previous?: CompactionCheckpoint
): string => {
  const turns: string[] = []
  if (previous) {
    for (const user of previous.retainedUserMessages) turns.push(`[user]\n${user.content}`)
    turns.push(`[summary]\n${previous.summary}`)
  }
  let current: string[] = []
  const flush = () => {
    if (current.length) turns.push(current.join('\n'))
    current = []
  }
  for (const entry of entries) {
    if (entry.kind === 'user') {
      flush()
      const { content } = videoFeedbackUserMessage(entry.content, entry.context.contentNodes)
      const text = (typeof content === 'string' ? content : JSON.stringify(content)).trim()
      current.push(text ? `[user]\n${text}` : '[user]')
    } else if (entry.kind === 'task_receipt') {
      current.push(`[task_receipt] ${entry.content}`)
    } else if (entry.kind === 'assistant') {
      const text = normalizeThoughtText(entry.content)
      if (text) current.push(`[ai] ${text}`)
      for (const call of entry.toolCalls) {
        current.push(`[tool_call] ${call.name}(${formatToolCallArgs(call.args)})`)
      }
    } else if (entry.kind === 'tool') {
      current.push(renderToolMessageLine(entry))
    }
  }
  flush()
  return turns.join('\n\n')
}
