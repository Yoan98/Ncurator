import { injectUrls, transformSchema } from '@browserbasehq/stagehand'
import { describe, expect, it } from 'vitest'
import { extractionSchema, renderExtraction } from '../../../../src/main/services/browser/engine/extraction'

describe('browser page extraction', () => {
  it('resolves only link fields, preserving the requested text and labels', () => {
    const [wire, paths] = transformSchema(extractionSchema, [])
    expect(paths.map((p) => p.segments)).toEqual([['links', '*', 'url']])
    const data = wire.parse({
      text: 'Section 0-43\n€42',
      links: [{ label: 'Details', url: '0-43' }, { label: 'Terms', url: '1-7' }]
    })
    for (const { segments } of paths)
      injectUrls(data, segments, { '0-43': 'https://example.org/info', '1-7': 'https://example.org/t' })
    expect(JSON.parse(renderExtraction(extractionSchema.parse(data)))).toEqual({
      text: 'Section 0-43\n€42',
      links: [
        { label: 'Details', url: 'https://example.org/info' },
        { label: 'Terms', url: 'https://example.org/t' }
      ]
    })
  })

  it('returns unwrapped text when the page has no resolved links', () => {
    const text = 'First\nSecond'
    expect(renderExtraction({ text, links: [] })).toBe(text)
    expect(renderExtraction({ text, links: [{ label: 'Missing', url: '' }] })).toBe(text)
  })
})
