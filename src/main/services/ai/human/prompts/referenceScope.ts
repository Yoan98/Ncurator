import { chatReferences } from '../../../../../shared/chatContent'
import type {
  ChatAttachment,
  ChatQuote,
  ChatMessageContentNode,
  DocumentSelectionNode,
  SelectedReference,
  VideoFeedbackNode
} from '../../../../../shared/types'
import type { AiReferenceScope } from '../../types'
import {
  groupVideoFeedback,
  videoFeedback,
  videoFeedbackText
} from '../../../../../shared/videoFeedback'

type ReferencedDocument = {
  address: string
  kbDocumentIds: string[]
  selections: DocumentSelectionNode[]
}

const renderAttachment = (attachment: ChatAttachment, index: number): string => {
  return `第 ${index} 个附件路径：${attachment.path}`
}

/** Generated boundaries do not trim or collapse the user's literal content. */
export const renderUserBlock = (label: string, content: string): string =>
  content ? `<${label}>\n${content}\n</${label}>` : ''

export const renderChatQuotes = (quotes: readonly ChatQuote[] = []): string =>
  renderUserBlock(
    '用户选中的文本',
    quotes.map(({ text }, index) => `${index + 1}. ${text}`).join('\n\n')
  )

export type UserMessageView = 'full' | 'checkpoint'

const renderSelection = (node: DocumentSelectionNode, view: UserMessageView): string => {
  const anchor = node.anchor
  const locatorOnly =
    anchor?.kind === 'ppt' ||
    anchor?.kind === 'excel' ||
    (anchor?.kind === 'text' && view === 'checkpoint')
  const positioning = [renderSelectionPosition(node)]
  if (node.engineRef) positioning.push('ref=' + node.engineRef)
  if (anchor?.kind === 'text') {
    positioning.push(`字符范围（LF、UTF-16）：[${anchor.start},${anchor.end})`)
    if (!locatorOnly && anchor.sourceText !== node.selectedText)
      positioning.push(renderUserBlock('源文件片段', anchor.sourceText))
  } else if (!locatorOnly) {
    positioning.push(
      renderUserBlock('选中内容的前文', node.contextBefore),
      renderUserBlock('选中内容的后文', node.contextAfter)
    )
  }
  const parts = [
    locatorOnly ? '' : renderUserBlock('选中内容', node.selectedText),
    renderUserBlock('定位信息', positioning.filter(Boolean).join('\n'))
  ]
  return renderUserBlock(`用户选中片段${node.number}`, parts.filter(Boolean).join('\n'))
}

const renderSelectionPosition = (node: DocumentSelectionNode): string => {
  const anchor = node.anchor
  if (!anchor) return ''
  switch (anchor.kind) {
    case 'text':
      return anchor.startLine === anchor.endLine
        ? `行号：第 ${anchor.startLine} 行`
        : `行号：第 ${anchor.startLine}–${anchor.endLine} 行`
    case 'pdf':
      return anchor.startPage === anchor.endPage
        ? `页码：第 ${anchor.startPage} 页`
        : `页码：第 ${anchor.startPage}–${anchor.endPage} 页`
    case 'ppt':
      return [
        `页码：第 ${anchor.page} 页`,
        anchor.mode === 'element' ? `选中元素：${anchor.elementId}` : `选中页面：${anchor.slideId}`
      ].join('\n')
    case 'excel':
      return `工作表：${anchor.sheetName}\n选中单元格范围：${anchor.range}`
  }
}

export const buildReferenceScope = (input: {
  contentNodes?: ChatMessageContentNode[]
  selectedReferences?: SelectedReference[]
  attachments?: ChatAttachment[]
}): AiReferenceScope => ({
  contentNodes: input.contentNodes,
  selectedReferences: input.contentNodes
    ? chatReferences(input.contentNodes)
    : input.selectedReferences || [],
  attachments: input.attachments || []
})

export const renderSelectedReferencesText = (
  scope: AiReferenceScope,
  view: UserMessageView = 'full'
): string => {
  const documents = new Map<string, ReferencedDocument>()
  const addReference = (reference: SelectedReference): void => {
    const address = reference.kind === 'web' ? reference.url : reference.absolutePath
    const existing = documents.get(address)
    documents.set(address, {
      address,
      kbDocumentIds: reference.kbDocumentIds,
      selections: existing?.selections || []
    })
  }
  for (const node of scope.contentNodes || []) {
    if (node.kind === 'reference') addReference(node.reference)
    if (node.kind !== 'document_selection') continue
    const address = node.filePath
    let document = documents.get(address)
    if (!document) {
      document = {
        address,
        kbDocumentIds: node.knowledge?.kbDocumentIds || [],
        selections: []
      }
      documents.set(address, document)
    }
    if (!document.selections.some((selection) => selection.id === node.id))
      document.selections.push(node)
    node.children.forEach((child) => {
      if (child.kind === 'reference') addReference(child.reference)
    })
  }
  if (!scope.contentNodes) scope.selectedReferences.forEach(addReference)
  return [...documents.values()]
    .map((document, index) => {
      const excerpts = document.selections.map((node) => renderSelection(node, view)).join('\n')
      const ids = document.kbDocumentIds.join(', ')
      return `${index + 1}. ${document.address}${ids ? `\n知识库文档ID：${ids}` : ''}${excerpts ? `\n${excerpts}` : ''}`
    })
    .join('\n\n')
}

// The log keeps a readable image reference. Only this node's frozen screenshot can replace it.
export const videoScreenshotLine = (node: VideoFeedbackNode): string =>
  `对应截图：${node.screenshotPath}`

export const renderVideoFeedback = (scope: AiReferenceScope): string =>
  groupVideoFeedback(videoFeedback(scope.contentNodes || []))
    .map(({ notes }) => {
      const { filePath, exportSource } = notes[0]
      const header = [`视频：${filePath}`]
      if (exportSource) {
        header.push(`剪辑工程：${exportSource.projectPath}`)
        if (exportSource.start > 0) header.push(`视频起点对应工程时间：${exportSource.start} 秒`)
      }
      const opinions = notes.map((node) => {
        const { range, timeSeconds } = node
        return [
          range
            ? `时间段：[${range.startSeconds}, ${range.endSeconds}) 秒\n截图时间：${timeSeconds} 秒`
            : `画面：${timeSeconds} 秒`,
          videoFeedbackText(node),
          videoScreenshotLine(node)
        ]
          .filter(Boolean)
          .join('\n')
      })
      return renderUserBlock('视频修改意见', [header.join('\n'), ...opinions].join('\n\n'))
    })
    .join('\n\n')

export const renderAttachmentsText = (scope: AiReferenceScope): string =>
  (scope.attachments || [])
    .map((attachment, index) => renderAttachment(attachment, index + 1))
    .join('\n')
