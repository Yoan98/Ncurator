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
    const limit = input.outputLimit ? ` Output limited to ${input.outputLimit} characters.` : ''
    return `(Showing lines ${input.startLine}-${input.endLine} of ${input.totalLines}.${limit} Use startLine=${input.nextStartLine} to continue.)`
  }
  return `(Showing lines ${input.startLine}-${input.endLine} of ${input.totalLines}.)`
}
