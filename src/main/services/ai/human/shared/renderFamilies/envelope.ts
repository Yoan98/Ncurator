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
