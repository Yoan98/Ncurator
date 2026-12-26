import type {
  ChatAttachment,
  ChatInlineContentNode,
  ChatQuote,
  ChatMessageContentNode,
  DocumentSelectionNode,
  SelectedReference
} from './types'
import { videoFeedback, videoFeedbackText, videoFeedbackLabel } from './videoFeedback'

export const selectionLabel = (node: DocumentSelectionNode): string =>
  `${node.filePath.split(/[/\\]/).pop() || node.filePath} · ${node.number}`

export const chatBodyText = (nodes: readonly ChatMessageContentNode[]): string =>
  nodes
    .map((node) => {
      if (node.kind === 'text') return node.text
      if (node.kind === 'reference') return `@${node.reference.name}`
      if (node.kind === 'video_feedback') return ''
      return `[${selectionLabel(node)}] ${chatBodyText(node.children)}`
    })
    .join('')

export const chatContentText = (nodes: readonly ChatMessageContentNode[]): string =>
  [
    ...videoFeedback(nodes).map(
      (node) => `[${videoFeedbackLabel(node)}] ${videoFeedbackText(node)}`
    ),
    chatBodyText(nodes)
  ]
    .filter(Boolean)
    .join('\n')

const chatInlineNodes = (
  nodes: readonly ChatMessageContentNode[]
): ChatInlineContentNode[] =>
  nodes.flatMap((node) =>
    node.kind === 'document_selection'
      ? node.children
      : node.kind === 'video_feedback'
        ? [{ kind: 'text' as const, text: videoFeedbackText(node) }]
        : [node]
  )

export const chatReferences = (nodes: readonly ChatMessageContentNode[]): SelectedReference[] => {
  const references = new Map<string, SelectedReference>()
  for (const node of chatInlineNodes(nodes)) {
    if (node.kind !== 'reference') continue
    const reference = node.reference
    const key = reference.kind === 'web' ? reference.url : reference.absolutePath
    references.set(key, reference)
  }
  return [...references.values()]
}

export const documentSelections = (
  nodes: readonly ChatMessageContentNode[]
): DocumentSelectionNode[] =>
  nodes.filter((node): node is DocumentSelectionNode => node.kind === 'document_selection')

export const hasVisibleText = (text: string): boolean =>
  Boolean(text.replace(/[\u200B-\u200D\u2060\uFEFF]/g, '').trim())

export const hasUserText = (nodes: readonly ChatMessageContentNode[]): boolean =>
  chatInlineNodes(nodes).some((node) => node.kind === 'text' && hasVisibleText(node.text))

export const hasMessageBody = (nodes: readonly ChatMessageContentNode[]): boolean =>
  hasUserText(nodes) || nodes.some((node) => node.kind !== 'text')

export const hasChatSubmissionContent = (
  nodes: readonly ChatMessageContentNode[],
  attachments: readonly ChatAttachment[],
  mode: 'start' | 'append',
  quotes?: readonly ChatQuote[]
): boolean =>
  mode === 'start'
    ? hasUserText(nodes)
    : hasMessageBody(nodes) ||
      !!quotes?.some(({ text }) => hasVisibleText(text)) ||
      attachments.some((item) => item?.status === 'ready' && Boolean(item.path?.trim()))

export const persistentChatContent = (
  nodes: readonly ChatMessageContentNode[]
): ChatMessageContentNode[] =>
  nodes.filter((node) => node.kind !== 'document_selection' && node.kind !== 'video_feedback')
