import type {
  DocxParagraphStyle,
  DocxReadContentNode,
  DocxReadParagraphNode,
  DocxReadTableCellNode,
  DocxReadTableNode,
  DocxStoryRef,
  DocxVisualKind
} from './nodeTypes'

export type * from './nodeTypes'

export type DocxTextRunSpec = {
  text: string
  bold: boolean
  italic: boolean
  underline: boolean
  color?: string
}
export type DocxLayoutMode = 'normal' | 'positioned'

export type DocxOutlineParagraphNode = {
  nodeId: string
  type: 'paragraph'
  nodeIndex: number
  layoutMode: DocxLayoutMode
  previousNodeId?: string
  nextNodeId?: string
  style?: DocxParagraphStyle
  text: string
  visuals?: DocxVisualSummary
  story: DocxStoryRef
}

export type DocxOutlineTableNode = {
  nodeId: string
  type: 'table'
  nodeIndex: number
  layoutMode: DocxLayoutMode
  previousNodeId?: string
  nextNodeId?: string
  rows: number
  cols: number
  text: string
  visuals?: DocxVisualSummary
  story: DocxStoryRef
}

export type DocxOutlineCellNode = {
  nodeId: string
  type: 'table_cell'
  nodeIndex: number
  layoutMode: DocxLayoutMode
  previousNodeId?: string
  nextNodeId?: string
  tableNodeId: string
  row: number
  col: number
  text: string
  visuals?: DocxVisualSummary
  story: DocxStoryRef
}

type DocxOutlineContainerMeta = {
  nodeId: string
  nodeIndex: number
  layoutMode: DocxLayoutMode
  previousNodeId?: string
  nextNodeId?: string
  text: string
  story: DocxStoryRef
  visuals?: DocxVisualSummary
}

export type DocxOutlineContainerNode = DocxOutlineContainerMeta & {
  type: 'content_control'
  tag?: string
}

export type DocxVisualSummary = {
  count: number
  kinds: DocxVisualKind[]
}

export type DocxOutlineNode =
  | DocxOutlineParagraphNode
  | DocxOutlineTableNode
  | DocxOutlineCellNode
  | DocxOutlineContainerNode

type DocxDetailedNodeMeta = {
  commentIds?: string[]
  revisionIds?: string[]
  nodeId: string
  nodeIndex: number
  layoutMode: DocxLayoutMode
  previousNodeId?: string
  nextNodeId?: string
  story: DocxStoryRef
}

export type DocxDetailedParagraphNode = DocxDetailedNodeMeta & Omit<DocxReadParagraphNode, 'nodeId'>

export type DocxDetailedTableNode = DocxDetailedNodeMeta & Omit<DocxReadTableNode, 'nodeId'>

export type DocxDetailedCellNode = DocxDetailedNodeMeta & {
  type: 'table_cell'
  tableNodeId: string
  row: number
  col: number
  style?: DocxReadTableCellNode['style']
  text: string
  children: DocxReadContentNode[]
}

type DocxDetailedContainerMeta = DocxDetailedNodeMeta & {
  text: string
  children: DocxReadContentNode[]
}

export type DocxDetailedContainerNode = DocxDetailedContainerMeta & {
  type: 'content_control'
  tag?: string
}

export type DocxDetailedNode =
  | DocxDetailedParagraphNode
  | DocxDetailedTableNode
  | DocxDetailedCellNode
  | DocxDetailedContainerNode

export type DocxValidationProblem = {
  code: string
  message: string
}

export type DocxOpenStats = {
  rootNodeCount: number
}
