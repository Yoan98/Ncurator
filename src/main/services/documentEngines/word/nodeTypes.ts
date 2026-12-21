export type DocxVisualKind = 'image' | 'chart' | 'diagram' | 'shape' | 'embedded_object'

export type DocxStoryType = 'body' | 'header' | 'footer' | 'footnote' | 'endnote' | 'textbox'

export type DocxStoryRef = {
  storyId: string
  type: DocxStoryType
}

export type DocxLength = {
  value: number
  unit: 'pt' | 'percent'
}

export type DocxBorder = {
  style: 'none' | 'single' | 'dashed' | 'dotted' | 'double'
  color?: string
  size?: number
}

export type DocxBorders = Partial<
  Record<'top' | 'right' | 'bottom' | 'left' | 'insideHorizontal' | 'insideVertical', DocxBorder>
>

export type DocxRunStyle = {
  bold?: boolean
  italic?: boolean
  underline?: boolean
  strike?: boolean
  color?: string
  highlight?: string
  fontFamily?: string
  fontSize?: number
}

export type DocxParagraphStyle = {
  styleId?: string
  alignment?: 'left' | 'center' | 'right' | 'justify'
  indent?: {
    left?: number
    right?: number
    firstLine?: number
    hanging?: number
  }
  spacing?: {
    before?: number
    after?: number
    line?: number
  }
  keepWithNext?: boolean
  pageBreakBefore?: boolean
}

export type DocxTableStyle = {
  alignment?: 'left' | 'center' | 'right'
  width?: DocxLength
  layout?: 'fixed' | 'autofit'
  borders?: DocxBorders
}

export type DocxTableRowStyle = {
  height?: number
  repeatHeader?: boolean
  cantSplit?: boolean
}

export type DocxTableCellStyle = {
  width?: DocxLength
  verticalAlignment?: 'top' | 'center' | 'bottom'
  shading?: string
  margins?: {
    top?: number
    right?: number
    bottom?: number
    left?: number
  }
  borders?: DocxBorders
}

export type DocxReadTextNode = { type: 'text'; text: string }
export type DocxReadTabNode = { type: 'tab' }
export type DocxReadBreakNode = { type: 'break'; kind: 'line' | 'page' | 'column' }

export type DocxReadRunNode = {
  type: 'run'
  nodeId: string
  style?: DocxRunStyle
  children: DocxReadRunChildNode[]
}

export type DocxReadHyperlinkNode = {
  type: 'hyperlink'
  nodeId: string
  target?: string
  anchor?: string
  children: DocxReadRunNode[]
}

export type DocxReadContentControlNode = {
  type: 'content_control'
  nodeId: string
  tag?: string
  children: DocxReadNode[]
}

export type DocxReadFieldNode = {
  type: 'field'
  nodeId: string
  instruction: string
  children: DocxReadNode[]
}

export type DocxReadBookmarkNode = {
  type: 'bookmark'
  bookmarkId: string
  kind: 'start' | 'end'
  name?: string
}

export type DocxReadMathNode = {
  type: 'math'
  text: string
}

export type DocxReadOpaqueNode = {
  type: 'opaque'
  name: string
  children: DocxReadNode[]
}

export type DocxReadVisualNode = {
  type: 'visual'
  nodeId: string
  kind: DocxVisualKind
  altText?: string
  imagePath?: string
  widthCm?: number
  heightCm?: number
  children?: DocxReadContentNode[]
}

export type DocxReadRunChildNode =
  | DocxReadTextNode
  | DocxReadTabNode
  | DocxReadBreakNode
  | DocxReadVisualNode

export type DocxReadParagraphNode = {
  type: 'paragraph'
  nodeId: string
  style?: DocxParagraphStyle
  text: string
  children: DocxReadInlineNode[]
}

export type DocxReadTableCellNode = {
  type: 'table_cell'
  nodeId: string
  row: number
  col: number
  style?: DocxTableCellStyle
  text: string
  children: DocxReadContentNode[]
}

export type DocxReadTableRowNode = {
  type: 'table_row'
  nodeId: string
  row: number
  style?: DocxTableRowStyle
  children: DocxReadTableCellNode[]
}

export type DocxReadTableNode = {
  type: 'table'
  nodeId: string
  style?: DocxTableStyle
  rows: number
  cols: number
  text: string
  children: DocxReadTableRowNode[]
}

export type DocxReadInlineNode =
  | DocxReadRunNode
  | DocxReadHyperlinkNode
  | DocxReadContentControlNode
  | DocxReadFieldNode
  | DocxReadBookmarkNode
  | DocxReadMathNode
  | DocxReadOpaqueNode

export type DocxReadContentNode =
  | DocxReadParagraphNode
  | DocxReadTableNode
  | DocxReadContentControlNode
  | DocxReadOpaqueNode

export type DocxReadNode =
  | DocxReadContentNode
  | DocxReadTableRowNode
  | DocxReadTableCellNode
  | DocxReadInlineNode
  | DocxReadRunChildNode
