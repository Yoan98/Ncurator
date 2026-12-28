import { renderTextFileEditModelResult } from '../../../../src/main/services/ai/human/shared/modelToolResultRenderers'
import { describe, expect, it } from 'vitest'
import { resolveRuntimeToolName } from '../../../../src/shared/runtimeCapabilities'
import { TOOLSET_DEFINITIONS } from '../../../../src/main/services/ai/human/toolsets'
import { textFileToolSpecs } from '../../../../src/main/services/ai/human/tools/textFile/toolSpecs'
import {
  TEXT_FILE_EDIT_SCHEMA,
  TEXT_FILE_WRITE_SCHEMA
} from '../../../../src/main/services/ai/human/tools/textFile/toolSchemas'

describe('ai unit text-file tool contract', () => {
  it('binds write and edit tools to the text-file toolset', () => {
    expect(Object.keys(textFileToolSpecs)).toEqual(['file_write', 'file_edit'])
    expect(TOOLSET_DEFINITIONS['text-file'].toolNames).toEqual(['file_write', 'file_edit'])
    Object.values(textFileToolSpecs).forEach((spec) => {
      expect(typeof spec.modelResult.renderSuccess).toBe('function')
    })
  })

  it('rejects unregistered legacy names', () => {
    expect(resolveRuntimeToolName('text_file_read')).toBeUndefined()
    expect(resolveRuntimeToolName('file_search')).toBeUndefined()
    expect(resolveRuntimeToolName('text_file_search')).toBeUndefined()
    expect(resolveRuntimeToolName('text_file_edit')).toBeUndefined()
    expect(resolveRuntimeToolName('file_read')).toBeUndefined()
    expect(resolveRuntimeToolName('unknown_tool')).toBeUndefined()
  })

  it('rejects structured document paths', () => {
    ;['report.docx', 'slides.pptx', 'notes.pdf', 'data.xlsx'].forEach((sourcePath) => {
      expect(
        TEXT_FILE_WRITE_SCHEMA.safeParse({
          sourcePath,
          mode: 'create',
          content: 'x'
        }).success
      ).toBe(false)
    })
  })

  it('separates full writes from partial edits', () => {
    const edits = [
      { oldText: 'a', newText: 'b' },
      { oldText: 'b', newText: 'c' }
    ]
    expect(
      TEXT_FILE_EDIT_SCHEMA.safeParse({ sourcePath: 'notes.md', match: 'all', edits }).success
    ).toBe(false)
    expect(
      TEXT_FILE_EDIT_SCHEMA.safeParse({ sourcePath: 'notes.md', action: 'edit', edits }).success
    ).toBe(false)
    expect(TEXT_FILE_WRITE_SCHEMA.safeParse({ sourcePath: 'notes.md', content: 'x' }).success).toBe(
      false
    )
    expect(
      TEXT_FILE_WRITE_SCHEMA.safeParse({
        sourcePath: 'notes.md',
        mode: 'create',
        content: 'new'
      }).success
    ).toBe(true)
    expect(
      TEXT_FILE_WRITE_SCHEMA.safeParse({
        sourcePath: 'notes.md',
        mode: 'rewrite',
        content: 'all new'
      }).success
    ).toBe(true)
    expect(
      TEXT_FILE_EDIT_SCHEMA.safeParse({
        sourcePath: 'notes.md',
        edits: [{ oldText: 'a', newText: 'b' }]
      }).success
    ).toBe(true)
    expect(
      TEXT_FILE_EDIT_SCHEMA.safeParse({
        sourcePath: 'notes.md',
        match: 'all',
        edits: [
          {
            oldText: 'a',
            newText: 'b'
          }
        ]
      }).success
    ).toBe(true)
  })
})

describe('tool result data fidelity', () => {
  it('preserves file_edit data', () => {
    const rendered = renderTextFileEditModelResult({
      toolName: 'file_edit',
      args: { sourcePath: '/workspace/app.ts' },
      data: {}
    })

    expect(rendered).toContain('/workspace/app.ts')
  })
})
