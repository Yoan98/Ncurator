import type { FamilyToolSpecs } from '../types'
import {
  renderTextFileEditModelResult,
  renderTextFileReadModelResult
} from '../../shared/modelToolResultRenderers'
import { TEXT_FILE_WRITE_SCHEMA, TEXT_FILE_EDIT_SCHEMA, TEXT_FILE_READ_SCHEMA } from './toolSchemas'

export const textFileToolSpecs = {
  file_read: {
    description: '读取代码、配置等 UTF-8 文本时优先使用，按行返回并支持续读。',
    inputSchema: TEXT_FILE_READ_SCHEMA,
    supportsParallel: true,
    modelResult: {
      renderSuccess: renderTextFileReadModelResult
    }
  },
  file_write: {
    description: '新建或整体改写 UTF-8 文本文件，局部替换用 file_edit。',
    inputSchema: TEXT_FILE_WRITE_SCHEMA,
    modelResult: { renderSuccess: renderTextFileEditModelResult }
  },
  file_edit: {
    description: '按原文片段批量替换 UTF-8 文本文件，整批提交或整批失败。',
    inputSchema: TEXT_FILE_EDIT_SCHEMA,
    modelResult: { renderSuccess: renderTextFileEditModelResult }
  }
} as const satisfies FamilyToolSpecs<'text-file'>
