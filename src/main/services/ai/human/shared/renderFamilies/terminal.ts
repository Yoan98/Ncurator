import { wrapModelTextLines } from './shared'

export const renderTerminalStream = (input: { output: string; markers: string[] }) => {
  const body = input.output.replace(/\r\n?/gu, '\n').replace(/\n$/u, '')
  const suffix = '\n' + input.markers.map((marker) => `[${marker}]`).join('\n')
  return { content: wrapModelTextLines(body) + suffix, protectedSuffixLength: suffix.length }
}

export const formatTerminalMarker = (key: string, value: string | number | boolean): string =>
  `${key}: ${String(value)}`
