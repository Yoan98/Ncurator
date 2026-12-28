import { wrapModelTextLines } from './shared'

export const renderProse = (lines: string[]): string =>
  wrapModelTextLines(lines.filter(Boolean).join('\n'))

export const renderFileMutationProse = (input: {
  path: string
  verb?: 'updated' | 'created'
  suffix?: string
}): string => {
  const verb = input.verb === 'created' ? '创建' : '更新'
  const base = `已${verb}文件 ${input.path}。`
  return renderProse([base, input.suffix || ''])
}

export const renderPlainConfirmation = (message: string): string => renderProse([message])
