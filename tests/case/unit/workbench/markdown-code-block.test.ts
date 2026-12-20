import { describe, expect, it } from 'vitest'
import { fromMarkdown } from 'mdast-util-from-markdown'
import {
  fenceStateOf,
  pickHighlightLanguage,
  resolveCodeLanguage
} from '../../../../src/shared/markdownCodeBlock'

const fenceStateOfMarkdown = (markdown: string): string[] => {
  const tree = fromMarkdown(markdown)
  const states: string[] = []
  const visit = (node: { type: string; type: string; children?: unknown[] } & Record<string, unknown>): void => {
    if (node.type === 'code') {
      const position = node.position as { start: { offset: number }; end: { offset: number } }
      states.push(fenceStateOf(markdown.slice(position.start.offset, position.end.offset)))
      return
    }
    for (const child of (node.children || []) as typeof node[]) visit(child)
  }
  visit(tree as never)
  return states
}

describe('resolveCodeLanguage', () => {
  it('maps common aliases to readable names and keeps candidates distinct', () => {
    expect(resolveCodeLanguage('js')).toEqual({
      kind: 'named',
      displayName: 'JavaScript',
      highlightCandidates: ['js', 'javascript']
    })
    expect(resolveCodeLanguage('JS')).toMatchObject({ displayName: 'JavaScript' })
    expect(resolveCodeLanguage('ts')).toMatchObject({ displayName: 'TypeScript' })
    expect(resolveCodeLanguage('py')).toMatchObject({ displayName: 'Python' })
    expect(resolveCodeLanguage('sh')).toMatchObject({
      kind: 'named',
      displayName: 'Shell',
      highlightCandidates: ['sh', 'bash', 'shell-session']
    })
    expect(resolveCodeLanguage('bash')).toEqual({
      kind: 'named',
      displayName: 'Bash',
      highlightCandidates: ['bash']
    })
    expect(resolveCodeLanguage('yml')).toMatchObject({ displayName: 'YAML' })
    expect(resolveCodeLanguage('cpp')).toMatchObject({ displayName: 'C++' })
    expect(resolveCodeLanguage('c++')).toEqual({
      kind: 'named',
      displayName: 'C++',
      highlightCandidates: ['c++', 'cpp']
    })
    expect(resolveCodeLanguage('csharp')).toEqual({
      kind: 'named',
      displayName: 'C#',
      highlightCandidates: ['csharp']
    })
    expect(resolveCodeLanguage('c#')).toEqual({
      kind: 'named',
      displayName: 'C#',
      highlightCandidates: ['c#', 'csharp']
    })
    expect(resolveCodeLanguage('rs')).toMatchObject({
      displayName: 'Rust',
      highlightCandidates: ['rs', 'rust']
    })
    expect(resolveCodeLanguage('md')).toMatchObject({ displayName: 'Markdown' })
  })

  it('treats empty and plain-text tags as plain so the UI can localize the label', () => {
    for (const tag of ['', '   ', null, undefined, 'text', 'TEXT', 'txt', 'plain', 'plaintext', 'plain-text']) {
      expect(resolveCodeLanguage(tag)).toEqual({ kind: 'plain', displayName: null })
    }
  })

  it('keeps unknown custom languages verbatim, never as plain text', () => {
    expect(resolveCodeLanguage('mydsl')).toEqual({
      kind: 'named',
      displayName: 'mydsl',
      highlightCandidates: ['mydsl']
    })
    expect(resolveCodeLanguage('My DSL')).toEqual({
      kind: 'named',
      displayName: 'My DSL',
      highlightCandidates: ['my dsl']
    })
    // 控制字符与多余空白不会进入头部语言名
    expect(resolveCodeLanguage('  my\u0007dsl  ')).toMatchObject({ displayName: 'my dsl' })
  })

  it('keeps unknown-language display names but lists highlighter aliases in order', () => {
    const result = resolveCodeLanguage('jsonc')
    expect(result).toMatchObject({ displayName: 'JSONC' })
    if (result.kind !== 'named') throw new Error('expected named')
    expect(pickHighlightLanguage(result.highlightCandidates, (id) => id === 'json5')).toBe('json5')
    expect(pickHighlightLanguage(result.highlightCandidates, (id) => id === 'json')).toBe('json')
    expect(pickHighlightLanguage(resolveCodeLanguage('mydsl').highlightCandidates as string[], () => false)).toBe(
      null
    )
  })
})

describe('fenceStateOf', () => {
  it('detects closed and open backtick fences, including longer markers and tildes', () => {
    expect(fenceStateOf('```js\nconst a = 1\n```')).toBe('closed')
    expect(fenceStateOf('```js\nconst a = 1')).toBe('open')
    expect(fenceStateOf('```js\n')).toBe('open')
    expect(fenceStateOf('```js')).toBe('open')
    expect(fenceStateOf('````md\n```\ninner\n```\n````')).toBe('closed')
    // 闭合行比开头短：仍在围栏内
    expect(fenceStateOf('````md\n```\nx')).toBe('open')
    expect(fenceStateOf('~~~ts\nlet a\n~~~')).toBe('closed')
    expect(fenceStateOf('~~~ts\nlet a\n```')).toBe('open')
    expect(fenceStateOf('```\n~~~\n```')).toBe('closed')
    // CRLF 与首尾空行（围栏内的空行）不影响判断
    expect(fenceStateOf('```py\r\nprint(1)\r\n\r\n```\r\n')).toBe('closed')
    expect(fenceStateOf('```py\nprint(1)\n\n')).toBe('open')
  })

  it('strips blockquote prefixes before recognizing the markers', () => {
    expect(fenceStateOf('> ```ts\n> const a = 1\n> ```')).toBe('closed')
    expect(fenceStateOf('> ```ts\n> const a = 1')).toBe('open')
  })

  it('reports none for indented code and non-fence slices', () => {
    expect(fenceStateOf('    const a = 1\n    const b = 2')).toBe('none')
    expect(fenceStateOf('')).toBe('none')
    expect(fenceStateOf('plain text')).toBe('none')
  })

  it('matches remark positions for standalone, nested, blank and streaming inputs', () => {
    expect(fenceStateOfMarkdown('```js\nconst a = 1\n```')).toEqual(['closed'])
    expect(fenceStateOfMarkdown('```js\nconst a = 1')).toEqual(['open'])
    expect(fenceStateOfMarkdown('```js\n```')).toEqual(['closed'])
    expect(fenceStateOfMarkdown('```\n```\n')).toEqual(['closed'])
    expect(fenceStateOfMarkdown('```\nx\n```\n后文')).toEqual(['closed'])
    expect(fenceStateOfMarkdown('~~~\nplain\n~~~')).toEqual(['closed'])
    expect(fenceStateOfMarkdown('    indented\n    code\n')).toEqual(['none'])
    expect(fenceStateOfMarkdown('- item\n\n  ```ts\n  let a = 1\n  ```')).toEqual(['closed'])
    expect(fenceStateOfMarkdown('- item\n\n  ```ts\n  let a = 1')).toEqual(['open'])
    expect(fenceStateOfMarkdown('> ```py\n> x = 1\n> ```')).toEqual(['closed'])
    expect(fenceStateOfMarkdown('````\n```js\n```\n````')).toEqual(['closed'])
    // 一段文字型流式尾块与独立围栏并存
    expect(fenceStateOfMarkdown('前文\n\n```ts\nlet a = 1\n```\n\n```py\nprint(')).toEqual([
      'closed',
      'open'
    ])
  })
})