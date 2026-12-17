import { describe, expect, it } from 'vitest'
import { strToU8, zipSync } from 'fflate'
import {
  checkOfficeArchive,
  renderOfficeCover
} from '../../../../src/main/services/attachments/officeCover'
import { supportsDocumentCover } from '../../../../src/shared/attachmentCover'

describe('attachment covers', () => {
  it('restricts document work to supported extensions on either platform', () => {
    expect(supportsDocumentCover('C:\\Documents\\Q2.XLSM')).toBe(true)
    expect(supportsDocumentCover('/tmp/report.DOC')).toBe(true)
    expect(supportsDocumentCover('/tmp/movie.mp4')).toBe(false)
    expect(supportsDocumentCover('/tmp/paper.pdf.zip')).toBe(false)
  })

  it('rejects malformed, excessive or highly compressed packages before rendering', () => {
    expect(() => checkOfficeArchive(strToU8('broken pptx'))).toThrow()
    expect(() =>
      checkOfficeArchive(zipSync({ 'word/document.xml': new Uint8Array(2 * 1024 * 1024) }))
    ).toThrow()
    const parts = Object.fromEntries(
      Array.from({ length: 2049 }, (_, i) => [String(i), new Uint8Array()])
    )
    expect(() => checkOfficeArchive(zipSync(parts))).toThrow()
  })

  it('renders a small DOCX and the first visible worksheet without system providers', async () => {
    const doc = zipSync({
      'word/document.xml': strToU8(
        '<w:document xmlns:w="urn:word"><w:p><w:r><w:t>Title</w:t></w:r></w:p></w:document>'
      )
    })
    const sheet = zipSync({
      'xl/workbook.xml': strToU8(
        '<workbook xmlns:r="urn:rels"><sheet state="hidden" r:id="a"/><sheet r:id="b"/></workbook>'
      ),
      'xl/_rels/workbook.xml.rels': strToU8(
        '<Relationships><Relationship Id="b" Target="worksheets/sheet2.xml"/></Relationships>'
      ),
      'xl/worksheets/sheet2.xml': strToU8(
        '<worksheet><row><c r="B2" t="s"><v>0</v></c></row></worksheet>'
      ),
      'xl/sharedStrings.xml': strToU8('<sst><si><t>Heading</t></si></sst>')
    })
    for (const [bytes, ext] of [
      [doc, '.docx'],
      [sheet, '.xlsx']
    ] as const) {
      checkOfficeArchive(bytes)
      const image = await renderOfficeCover(bytes, ext)
      expect(image?.toString('ascii', 1, 4)).toBe('PNG')
      expect(Math.max(image!.readUInt32BE(16), image!.readUInt32BE(20))).toBe(320)
    }
  })
})
