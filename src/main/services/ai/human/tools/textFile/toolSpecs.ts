import type { HumanToolSpec } from '../types'
import {
  renderTextFileEditModelResult,
  renderTextFileReadModelResult
} from '../../shared/modelToolResultRenderers'
import { TEXT_FILE_EDIT_SCHEMA, TEXT_FILE_READ_SCHEMA } from './toolSchemas'

export const TEXT_FILE_READ_TOOL_SPEC: HumanToolSpec<
  import('zod/v4').infer<typeof TEXT_FILE_READ_SCHEMA>,
  'file_read',
  'text-file'
> = {
  name: 'file_read',
  familyId: 'text-file',
  toolsetIds: ['text-file'],
  inputSchema: TEXT_FILE_READ_SCHEMA,
  promptSpec: {
    name: 'file_read',
    description:
      '读取代码、配置、Markdown、TXT 等 UTF-8 文本文件时优先使用此工具，按行返回内容并支持续读。'
  },
  supportsParallel: true,
  modelResult: {
    renderSuccess: renderTextFileReadModelResult
  }
}

export const TEXT_FILE_EDIT_TOOL_SPEC: HumanToolSpec<
  import('zod/v4').infer<typeof TEXT_FILE_EDIT_SCHEMA>,
  'file_edit',
  'text-file'
> = {
  name: 'file_edit',
  familyId: 'text-file',
  toolsetIds: ['text-file'],
  inputSchema: TEXT_FILE_EDIT_SCHEMA,
  promptSpec: {
    name: 'file_edit',
    description:
      '创建或修改代码、配置、Markdown、TXT 等 UTF-8 文本文件时优先使用此工具，支持新建、整体改写、精确替换和全文替换。'
  },
  modelResult: { renderSuccess: renderTextFileEditModelResult }
}

export const TEXT_FILE_TOOL_SPECS = [TEXT_FILE_READ_TOOL_SPEC, TEXT_FILE_EDIT_TOOL_SPEC] as const

export type { FileEditInput, FileEditOutput, FileReadInput, FileReadOutput } from './toolSchemas'

export { TEXT_FILE_READ_MAX_LINE_CHARS, TEXT_FILE_READ_MAX_LINES } from './toolSchemas'
