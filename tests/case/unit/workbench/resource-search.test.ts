import { describe, expect, it } from 'vitest'
import {
  getWebAddress,
  resourceChoices
} from '../../../../src/renderer/src/components/workbench/resourceSearch'
import type { FileReference } from '../../../../src/shared/types'

const file: FileReference = {
  kind: 'file',
  workspaceId: 'one',
  nodeId: 'file-1',
  name: '分镜.md',
  relativePath: '素材/分镜.md',
  absolutePath: '/项目/素材/分镜.md',
  kbAvailability: 'not_indexed',
  kbDocumentIds: []
}
const history = [{ title: '分镜教程', url: 'https://example.org/guide' }]

describe('workbench new tab search', () => {
  it('does not suggest anything for an empty input', () => {
    expect(resourceChoices(' ', [file], history)).toEqual([])
  })
  it('puts exact file names and paths ahead of web search', () => {
    for (const query of ['分镜.MD', file.relativePath, file.absolutePath]) {
      expect(resourceChoices(query, [file], history)[0]).toEqual({ kind: 'file', file })
    }
  })
  it('shows an explicit search action, workspace matches and relevant visits', () => {
    const choices = resourceChoices('分镜', [file], history)
    expect(choices.map((item) => item.kind)).toEqual(['search', 'file', 'history'])
    const [search] = resourceChoices('风 & 海#1', [], history)
    expect(search.kind).toBe('search')
    if (search.kind === 'search')
      expect(new URL(search.url).searchParams.get('q')).toBe('风 & 海#1')
  })
  it('preserves protocol, adds https to bare hosts and avoids duplicate visits', () => {
    expect(getWebAddress('http://localhost:8080/a')).toBe('http://localhost:8080/a')
    expect(getWebAddress('127.0.0.1:8080')).toBe('https://127.0.0.1:8080/')
    expect(resourceChoices('example.org/guide', [], history).map((x) => x.kind)).toEqual([
      'address',
      'search'
    ])
  })
  it('does not navigate to arbitrary schemes, local files or plain text', () => {
    for (const query of [
      '分镜.md',
      'hello world',
      'file:///a.txt',
      'javascript:alert(1)',
      'C:\\folder\\file.txt'
    ]) {
      expect(getWebAddress(query)).toBeUndefined()
    }
  })
})
