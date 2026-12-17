import type { JsonObject } from '../../../../../../shared/types'
import type { RuntimeToolName } from '../../../../../../shared/runtimeCapabilities'
import type { z } from 'zod/v4'
import type { RuntimeToolsetId } from '../../types'
import type { HumanToolSpec } from '../types'
import {
  docxReadAnnotationsSchema,
  docxCommentsRevisionsSchema,
  docxContentEditSchema,
  docxFormatSchema,
  docxOutlineSchema,
  docxReadNodesSchema,
  docxSearchSchema,
  docxTableEditSchema
} from './toolSchemas'
import { createStaticExecutionMetaResolver, readStringArg } from '../utils/toolSpecUtils'
import {
  renderDocxContentEditModelResult,
  renderDocxMutationModelResult,
  renderDocxOutlineModelResult,
  renderDocxReadNodesModelResult,
  renderDocxSearchModelResult
} from '../../shared/modelToolResultRenderers'

const readMeta = createStaticExecutionMetaResolver({
  mutability: 'read_only',
  getResourceKey: (args) => readStringArg(args, 'sourcePath'),
  defaultResourceKey: 'docx'
})

const writeMeta = createStaticExecutionMetaResolver({
  mutability: 'mutating',
  getResourceKey: (args) => readStringArg(args, 'sourcePath'),
  defaultResourceKey: 'docx'
})

type DocxToolSpec<
  TArgs extends JsonObject = JsonObject,
  TName extends RuntimeToolName = RuntimeToolName,
  TToolsetId extends RuntimeToolsetId = RuntimeToolsetId
> = HumanToolSpec<TArgs, TName, TToolsetId> & { activityActionType: string }

export const DOCX_READ_OUTLINE_TOOL_SPEC = {
  name: 'docx_read_outline',
  familyId: 'docx',
  toolsetIds: ['docx-read'],
  inputSchema: docxOutlineSchema,
  promptSpec: {
    name: 'docx_read_outline',
    description: '读取 Word 文档大纲，包含分节和各部分内容概览。'
  },
  resolveExecutionMeta: readMeta,
  modelResult: {
    renderSuccess: renderDocxOutlineModelResult
  },
  activityActionType: 'docx_read_outline'
} satisfies DocxToolSpec<z.infer<typeof docxOutlineSchema>, 'docx_read_outline', 'docx-read'>

export const DOCX_SEARCH_TOOL_SPEC = {
  name: 'docx_search',
  familyId: 'docx',
  toolsetIds: ['docx-read'],
  inputSchema: docxSearchSchema,
  promptSpec: {
    name: 'docx_search',
    description: '在 Word 文档中按文字或正则表达式搜索。'
  },
  resolveExecutionMeta: readMeta,
  modelResult: {
    renderSuccess: renderDocxSearchModelResult
  },
  activityActionType: 'docx_search'
} satisfies DocxToolSpec<z.infer<typeof docxSearchSchema>, 'docx_search', 'docx-read'>

export const DOCX_READ_NODES_TOOL_SPEC = {
  name: 'docx_read_nodes',
  familyId: 'docx',
  toolsetIds: ['docx-read'],
  inputSchema: docxReadNodesSchema,
  promptSpec: {
    name: 'docx_read_nodes',
    description: '读取 Word 文档的指定节点或节点范围，包含详细内容和有效格式。'
  },
  resolveExecutionMeta: readMeta,
  modelResult: {
    renderSuccess: renderDocxReadNodesModelResult
  },
  activityActionType: 'docx_read_nodes'
} satisfies DocxToolSpec<z.infer<typeof docxReadNodesSchema>, 'docx_read_nodes', 'docx-read'>

const defineMutationSpec = <
  TName extends RuntimeToolName,
  TSchema extends z.ZodType,
  TToolsetId extends RuntimeToolsetId
>(input: {
  name: TName
  toolsetId: TToolsetId
  schema: TSchema
  description: string
  modelResult: HumanToolSpec['modelResult']
}) => ({
  name: input.name,
  familyId: 'docx' as const,
  toolsetIds: [input.toolsetId],
  inputSchema: input.schema,
  promptSpec: { name: input.name, description: input.description },
  resolveExecutionMeta: writeMeta,
  modelResult: input.modelResult,
  activityActionType: input.name
})

export const DOCX_CONTENT_EDIT_TOOL_SPEC = defineMutationSpec({
  name: 'docx_content_edit',
  toolsetId: 'docx-write',
  schema: docxContentEditSchema,
  description: '创建 Word 文档，或编辑文字、段落、图片、单元格及页眉页脚内容。',
  modelResult: { renderSuccess: renderDocxContentEditModelResult }
})

export const DOCX_FORMAT_TOOL_SPEC = defineMutationSpec({
  name: 'docx_format',
  toolsetId: 'docx-write',
  schema: docxFormatSchema,
  description: '修改 Word 文档的文字格式、段落格式、样式、编号和页面布局。',
  modelResult: { renderSuccess: renderDocxMutationModelResult }
})

export const DOCX_TABLE_EDIT_TOOL_SPEC = defineMutationSpec({
  name: 'docx_table_edit',
  toolsetId: 'docx-write',
  schema: docxTableEditSchema,
  description: '创建或删除 Word 文档中的表格，修改表格结构和样式。',
  modelResult: { renderSuccess: renderDocxMutationModelResult }
})

export const DOCX_COMMENTS_REVISIONS_TOOL_SPEC = defineMutationSpec({
  name: 'docx_comments_revisions',
  toolsetId: 'docx-write',
  schema: docxCommentsRevisionsSchema,
  description: '管理 Word 文档的批注和修订，支持回复批注、开关修订及接受或拒绝修订。',
  modelResult: { renderSuccess: renderDocxMutationModelResult }
})

export const DOCX_READ_ANNOTATIONS_TOOL_SPEC = {
  ...DOCX_READ_NODES_TOOL_SPEC,
  name: 'docx_read_annotations',
  activityActionType: 'docx_read_annotations',
  inputSchema: docxReadAnnotationsSchema,
  promptSpec: {
    name: 'docx_read_annotations',
    description: '读取 Word 文档的批注、回复和修订记录。'
  },
  modelResult: { renderSuccess: ({ data }) => JSON.stringify(data) }
} satisfies DocxToolSpec<
  z.infer<typeof docxReadAnnotationsSchema>,
  'docx_read_annotations',
  'docx-read'
>
export const DOCX_READ_TOOL_SPECS = [
  DOCX_READ_ANNOTATIONS_TOOL_SPEC,
  DOCX_READ_OUTLINE_TOOL_SPEC,
  DOCX_SEARCH_TOOL_SPEC,
  DOCX_READ_NODES_TOOL_SPEC
] as const

export const DOCX_WRITE_TOOL_SPECS = [
  DOCX_CONTENT_EDIT_TOOL_SPEC,
  DOCX_FORMAT_TOOL_SPEC,
  DOCX_TABLE_EDIT_TOOL_SPEC,
  DOCX_COMMENTS_REVISIONS_TOOL_SPEC
] as const

export const DOCX_TOOL_SPECS = [...DOCX_READ_TOOL_SPECS, ...DOCX_WRITE_TOOL_SPECS] as const
