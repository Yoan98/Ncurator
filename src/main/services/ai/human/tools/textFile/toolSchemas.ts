import { z } from 'zod/v4'
import type { TextFileEditOutput, TextFileReadOutput } from './outputTypes'

const STRUCTURED_FILE_EXTENSION_PATTERN = /\.(?:doc|docx|ppt|pptx|pdf|xls|xlsx|odt|ods|odp)$/iu

export const TEXT_FILE_READ_MAX_LINES = 2_000
export const TEXT_FILE_READ_MAX_LINE_CHARS = 2_000

const textFilePathSchema = z
  .string()
  .min(1)
  .refine((value) => !STRUCTURED_FILE_EXTENSION_PATTERN.test(value), {
    message: '文件工具仅支持 UTF-8 文本，不支持 DOCX、PDF、PPTX、XLSX 等结构化文档'
  })
  .meta({
    'x-constraint': '文件工具仅支持 UTF-8 文本，不支持 DOCX、PDF、PPTX、XLSX 等结构化文档'
  })
  .describe('UTF-8 文本文件绝对路径；不支持 docx、pdf、pptx、xlsx')

const textFileSourcePathField = textFilePathSchema

export const TEXT_FILE_READ_SCHEMA = z.object({
  sourcePath: textFileSourcePathField,
  startLine: z.number().int().min(1).optional().describe('1-based 起始行号，缺省从第 1 行开始'),
  lineCount: z
    .number()
    .int()
    .min(1)
    .max(TEXT_FILE_READ_MAX_LINES)
    .optional()
    .describe(`读取行数，缺省及最大为 ${TEXT_FILE_READ_MAX_LINES} 行`)
})

const fileEditItemSchema = z
  .object({
    oldText: z.string().min(1).describe('被替换的原文片段，必须唯一匹配；'),
    newText: z.string().describe('替换后的文字')
  })
  .strict()

export const TEXT_FILE_EDIT_SCHEMA = z.discriminatedUnion('action', [
  z.object({
    sourcePath: textFileSourcePathField,
    action: z.literal('create').describe('新建文件'),
    content: z.string().describe('完整文件内容')
  }),
  z.object({
    sourcePath: textFileSourcePathField,
    action: z.literal('rewrite').describe('完整改写已有文件'),
    content: z.string().describe('完整文件内容')
  }),
  z.object({
    sourcePath: textFileSourcePathField,
    action: z.literal('edit').describe('批量文本替换'),
    edits: z
      .array(fileEditItemSchema)
      .min(1)
      .describe('替换项列表；每项 oldText 必须唯一匹配且互不重叠')
  }),
  z.object({
    sourcePath: textFileSourcePathField,
    action: z.literal('replaceAll').describe('全文替换所有匹配'),
    oldText: z.string().min(1).describe('被替换的原文片段，会替换文件中全部匹配；'),
    newText: z.string().describe('替换后的文字')
  })
])

export type FileReadInput = z.infer<typeof TEXT_FILE_READ_SCHEMA>
export type FileEditInput = z.infer<typeof TEXT_FILE_EDIT_SCHEMA>

export type FileReadOutput = TextFileReadOutput
export type FileEditOutput = TextFileEditOutput

export type { TextFileEditOutput, TextFileReadOutput } from './outputTypes'
