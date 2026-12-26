import { HumanMessage, type BaseMessage } from '@langchain/core/messages'
import { normalizeThoughtText } from '../../../../../../shared/thoughtText'
import type { ChatMessageLogEntry } from '../../../../../../shared/types'
import { videoFeedbackUserMessage } from '../../memory/videoFeedback'
import { renderReadImageModelResult } from '../../shared/modelToolResultRenderers'
import { wrapCompactionCheckpointContent } from '../../prompts/compaction'

const CURRENT_USER_MARKER = 'ncurator_current_user'
const COMPACTION_USER_MARKER = 'ncurator_compaction_user'
const WORKSPACE_INSTRUCTIONS_MARKER = 'ncurator_workspace_instructions'
const COMPACTION_TOOL_RESULT_MAX_CHARS = 2000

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

const MAX_TOOL_CALL_ARG_LENGTH = 300

const formatToolCallArgValue = (value: unknown): string => {
  const rendered =
    typeof value === 'string' || (typeof value === 'object' && value !== null)
      ? JSON.stringify(value)
      : String(value)
  return rendered.length > MAX_TOOL_CALL_ARG_LENGTH
    ? `${rendered.slice(0, MAX_TOOL_CALL_ARG_LENGTH)}…`
    : rendered
}

const formatToolCallArgs = (args: object): string =>
  Object.entries(args)
    .map(([key, value]) => `${key}=${formatToolCallArgValue(value)}`)
    .join(', ')

const truncateCompactionToolBody = (content: string): string => {
  const characters = Array.from(content)
  if (characters.length <= COMPACTION_TOOL_RESULT_MAX_CHARS) return content
  const omitted = characters.length - COMPACTION_TOOL_RESULT_MAX_CHARS
  return `${characters.slice(0, COMPACTION_TOOL_RESULT_MAX_CHARS).join('')}\n\n... [已省略 ${omitted} 个字符]`
}

type ToolEntry = Extract<ChatMessageLogEntry, { kind: 'tool' }>

const renderToolMessageLine = (entry: ToolEntry): string => {
  // Only the renderer knows the boundary. Command output may contain marker-like text.
  const suffixLength = entry.protectedSuffixLength ?? 0
  const body = suffixLength ? entry.content.slice(0, -suffixLength) : entry.content
  const suffix = suffixLength ? entry.content.slice(-suffixLength) : ''
  const text = truncateCompactionToolBody(body.trim()) + suffix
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
  previousSummary?: string
): string => {
  const turns: string[] = []
  let current: string[] = previousSummary?.trim()
    ? [`[user]\n${wrapCompactionCheckpointContent(previousSummary)}`]
    : []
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
