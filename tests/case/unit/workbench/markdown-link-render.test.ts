import { describe, expect, it } from 'vitest'
import { fromMarkdown } from 'mdast-util-from-markdown'
import { repairMarkdownLinkDestinations } from '../../../../src/shared/markdownLink'
import {
  fileExtensionOf,
  imageMimeFromPath,
  isImageFilePath
} from '../../../../src/shared/imageFiles'
import { getFileIconKind } from '../../../../src/shared/fileIconKind'

describe('repairMarkdownLinkDestinations', () => {
  it('wraps destinations that contain spaces', () => {
    expect(repairMarkdownLinkDestinations('[报告](/Users/me/My Docs/a.pdf)')).toBe(
      '[报告](</Users/me/My Docs/a.pdf>)'
    )
    expect(repairMarkdownLinkDestinations('![封面](/Users/me/My Docs/cover.png)')).toBe(
      '![封面](</Users/me/My Docs/cover.png>)'
    )
    expect(repairMarkdownLinkDestinations('[方案](D:\\工作\\方案 v2.docx)')).toBe(
      '[方案](<D:/工作/方案 v2.docx>)'
    )
    expect(repairMarkdownLinkDestinations('[站点](https://example.com/a b)')).toBe(
      '[站点](<https://example.com/a b>)'
    )
  })

  it('keeps already valid destinations untouched', () => {
    expect(repairMarkdownLinkDestinations('[a](/tmp/a.md)')).toBe('[a](/tmp/a.md)')
    expect(repairMarkdownLinkDestinations('[a](</tmp/a b.md>)')).toBe('[a](</tmp/a b.md>)')
    expect(repairMarkdownLinkDestinations('[a](/tmp/a.md "标题")')).toBe('[a](/tmp/a.md "标题")')
    expect(repairMarkdownLinkDestinations('[a](见 附录 B)')).toBe('[a](见 附录 B)')
  })

  it('never rewrites code blocks or inline code', () => {
    const fenced = ['```', '[报告](/Users/me/My Docs/a.pdf)', '```'].join('\n')
    expect(repairMarkdownLinkDestinations(fenced)).toBe(fenced)
    const inline = '`[报告](/Users/me/My Docs/a.pdf)`'
    expect(repairMarkdownLinkDestinations(inline)).toBe(inline)
  })

  it('handles several links in one paragraph', () => {
    expect(repairMarkdownLinkDestinations('[a](/x/A b.md) 与 [b](/y/C d.md)')).toBe(
      '[a](</x/A b.md>) 与 [b](</y/C d.md>)'
    )
  })

  it('preserves Windows dot directories through the real CommonMark parser', () => {
    const filePath = String.raw`C:\Users\Admin\.ncurator\tests\.tmp\preview.mp4`
    for (const destination of [filePath, `<${filePath}>`, `file:///${filePath}`]) {
      const tree = fromMarkdown(repairMarkdownLinkDestinations(`![视频](${destination})`))
      const paragraph = tree.children[0]
      if (paragraph.type !== 'paragraph') throw new Error('Expected a paragraph')
      const image = paragraph.children[0]
      if (image.type !== 'image') throw new Error('Expected a video image')
      expect(decodeURIComponent(image.url)).toBe(
        destination.replace(/[<>]/g, '').replace(/\\/g, '/')
      )
    }
  })

  it('keeps title text and code samples when normalizing Windows destinations', () => {
    expect(repairMarkdownLinkDestinations(String.raw`[文档](C:\.work\a.md "a\b")`)).toBe(
      String.raw`[文档](C:/.work/a.md "a\b")`
    )
    const code = '`' + String.raw`![视频](<C:\.work\a.mp4>)` + '`'
    expect(repairMarkdownLinkDestinations(code)).toBe(code)
  })
})

describe('image file metadata', () => {
  it('detects image paths by extension', () => {
    expect(isImageFilePath('/tmp/a.PNG')).toBe(true)
    expect(isImageFilePath('/tmp/a.jpeg')).toBe(true)
    expect(isImageFilePath('/tmp/a.md')).toBe(false)
    expect(fileExtensionOf('/tmp/.gitignore')).toBe('')
  })

  it('maps extensions to mime types', () => {
    expect(imageMimeFromPath('/tmp/a.jpg')).toBe('image/jpeg')
    expect(imageMimeFromPath('/tmp/a.svg')).toBe('image/svg+xml')
    expect(imageMimeFromPath('/tmp/a.unknown')).toBe('application/octet-stream')
  })
})

describe('reference icon kind', () => {
  it('identifies document, media and common file formats across surfaces', () => {
    expect(getFileIconKind('/tmp/cover.png')).toBe('image')
    expect(getFileIconKind('/tmp/notes.md')).toBe('markdown')
    expect(getFileIconKind('/tmp/report.pdf')).toBe('pdf')
    expect(getFileIconKind('/tmp/archive.bin')).toBe('file')
    expect(getFileIconKind('/tmp/report.html')).toBe('html')
    expect(getFileIconKind('https://example.com/clip.MOV?download=1')).toBe('video')
    expect(getFileIconKind('/tmp/legacy.doc')).toBe('docx')
    expect(getFileIconKind('report.DOCX')).toBe('docx')
    expect(getFileIconKind('notes.txt')).toBe('txt')
    expect(getFileIconKind('dataset.csv')).toBe('csv')
    expect(getFileIconKind('budget.XLSX')).toBe('xlsx')
    expect(getFileIconKind('summary.ppt')).toBe('ppt')
    expect(getFileIconKind('summary.pptx')).toBe('ppt')
    expect(getFileIconKind('archive.zip')).toBe('archive')
    expect(getFileIconKind('index.tsx')).toBe('code')
    expect(getFileIconKind('component', '.js')).toBe('code')
    expect(getFileIconKind('recording.m4a')).toBe('audio')
    expect(getFileIconKind('https://example.com/clip.OPUS?download=1')).toBe('audio')
    expect(getFileIconKind('notes.constructor')).toBe('file')
    expect(getFileIconKind('notes.__proto__')).toBe('file')
  })
})
