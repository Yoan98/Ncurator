import { useContext } from 'react'
import type { ChatMessageContentNode, VideoFeedbackNode } from '../../../../../shared/types'
import { selectionLocations } from './referenceVisuals'
import ReferenceInlineToken from './ReferenceInlineToken'
import DocumentSelectionToken from './DocumentSelectionToken'
import { DocumentSelectionContext } from './DocumentSelectionContext'

export default function ChatContent({
  nodes,
  onOpenFile
}: {
  onOpenFile: (path: string, name: string) => void
  nodes: Exclude<ChatMessageContentNode, VideoFeedbackNode>[]
}) {
  const selections = useContext(DocumentSelectionContext)
  const locations = selectionLocations(nodes.filter((n) => n.kind === 'document_selection'))
  return nodes.map((node, index) => {
    if (node.kind === 'text') return <span key={index}>{node.text}</span>
    if (node.kind === 'reference')
      return <ReferenceInlineToken key={index} reference={node.reference} onOpenFile={onOpenFile} />
    return (
      <span key={node.id}>
        <DocumentSelectionToken
          node={node}
          location={locations.get(node.id)!}
          onClick={() => selections?.navigate(node)}
        />
        <ChatContent nodes={node.children} onOpenFile={onOpenFile} />
      </span>
    )
  })
}
