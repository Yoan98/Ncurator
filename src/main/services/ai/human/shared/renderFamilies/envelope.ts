import { escapeXmlAttribute, wrapModelTextLines } from './shared'

export const renderFileEnvelope = (input: {
  path: string
  type: string
  bodyLines: string[]
  footer?: string
}): string => {
  const lines = [
    `<file path="${escapeXmlAttribute(input.path)}">`,
    `<type>${input.type}</type>`,
    ...input.bodyLines,
    ...(input.footer ? [input.footer] : []),
    '</file>'
  ]
  return wrapModelTextLines(lines.join('\n'))
}

export const numberFileLine = (line: string, lineNumber: number): string => `${lineNumber}: ${line}`

export const renderNumberedFileLines = (input: {
  content: string
  startLine: number
}): string[] => {
  const lines = input.content.split(/\r\n|\r|\n/u)
  return lines.map((line, index) => numberFileLine(line, input.startLine + index))
}

export const formatReadRangeFooter = (input: {
  startLine: number
  endLine: number
  totalLines: number
  nextStartLine?: number
  outputLimit?: number
}): string => {
  if (input.nextStartLine !== undefined) {
    const limit = input.outputLimit ? `输出上限为 ${input.outputLimit} 个字符。` : ''
    return `（显示第 ${input.startLine}-${input.endLine} 行，共 ${input.totalLines} 行。${limit}使用 startLine=${input.nextStartLine} 继续读取。）`
  }
  return `（显示第 ${input.startLine}-${input.endLine} 行，共 ${input.totalLines} 行。）`
}
