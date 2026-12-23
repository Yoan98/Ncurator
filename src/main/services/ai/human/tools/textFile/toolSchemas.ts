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
  .describe('UTF-8 文本文件绝对路径，不支持 docx、pdf、pptx、xlsx 等结构化文档')

export const TEXT_FILE_READ_SCHEMA = z.strictObject({
  sourcePath: textFilePathSchema,
  startLine: z.number().int().min(1).optional().describe('1-based 起始行号，缺省从第 1 行开始'),
  lineCount: z
    .number()
    .int()
    .min(1)
    .max(TEXT_FILE_READ_MAX_LINES)
    .optional()
    .describe(`读取行数，默认为 ${TEXT_FILE_READ_MAX_LINES} 行`)
})

const fileEditItemSchema = z
  .object({
    oldText: z.string().min(1).describe('被替换的原文片段'),
    newText: z.string().describe('替换后的文字')
  })
  .strict()

export const TEXT_FILE_WRITE_SCHEMA = z.strictObject({
  sourcePath: textFilePathSchema,
  mode: z.enum(['create', 'rewrite']).describe('create 只新建文件，rewrite 只完整改写已有文件'),
  content: z.string().describe('完整文件内容')
})
export const TEXT_FILE_EDIT_SCHEMA = z
  .strictObject({
    sourcePath: textFilePathSchema,
    edits: z.array(fileEditItemSchema).min(1).describe('基于原文的替换列表，匹配范围不得重叠'),
    match: z
      .enum(['unique', 'all'])
      .optional()
      .describe('默认 unique，每项必须唯一匹配；all 只允许一项，替换全部匹配')
  })
  .refine((a) => a.match !== 'all' || a.edits.length === 1, {
    path: ['edits'],
    message: '全文替换只允许一个替换项'
  })

export type FileWriteInput = z.infer<typeof TEXT_FILE_WRITE_SCHEMA>
export type FileReadInput = z.infer<typeof TEXT_FILE_READ_SCHEMA>
export type FileEditInput = z.infer<typeof TEXT_FILE_EDIT_SCHEMA>

export type FileReadOutput = TextFileReadOutput
export type FileEditOutput = TextFileEditOutput

export type { TextFileEditOutput, TextFileReadOutput } from './outputTypes'
