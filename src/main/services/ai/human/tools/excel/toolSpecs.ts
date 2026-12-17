import { z } from 'zod/v4'
import type { JsonObject } from '../../../../../../shared/types'
import type { RuntimeToolName } from '../../../../../../shared/runtimeCapabilities'
import type { RuntimeToolsetId } from '../../types'
import type { HumanToolSpec } from '../types'
import { createStaticExecutionMetaResolver, readStringArg } from '../utils/toolSpecUtils'
import { excelEditSchema, excelReadSchema } from './toolSchemas'
import {
  renderExcelEditModelResult,
  renderExcelReadModelResult
} from '../../shared/modelToolResultRenderers'

type ExcelSpec<
  TArgs extends JsonObject,
  TName extends RuntimeToolName,
  TToolset extends RuntimeToolsetId
> = HumanToolSpec<TArgs, TName, TToolset>

const readMeta = createStaticExecutionMetaResolver({
  mutability: 'read_only',
  getResourceKey: (args) => readStringArg(args, 'sourcePath'),
  defaultResourceKey: 'excel'
})
const writeMeta = createStaticExecutionMetaResolver({
  mutability: 'mutating',
  getResourceKey: (args) => readStringArg(args, 'sourcePath'),
  defaultResourceKey: 'excel'
})

export const EXCEL_READ_TOOL_SPEC = {
  name: 'excel_read',
  familyId: 'excel',
  toolsetIds: ['excel-read'],
  inputSchema: excelReadSchema,
  promptSpec: {
    name: 'excel_read',
    description: '读取 Excel 工作簿结构、单元格数据、公式和格式，支持搜索。'
  },
  resolveExecutionMeta: readMeta,
  modelResult: { renderSuccess: renderExcelReadModelResult }
} satisfies ExcelSpec<z.infer<typeof excelReadSchema>, 'excel_read', 'excel-read'>

export const EXCEL_EDIT_TOOL_SPEC = {
  name: 'excel_edit',
  familyId: 'excel',
  toolsetIds: ['excel-write'],
  inputSchema: excelEditSchema,
  promptSpec: {
    name: 'excel_edit',
    description:
      '创建 Excel 工作簿，或编辑工作表、单元格、公式、格式和表格结构。新建工作簿初始不含工作表。'
  },
  resolveExecutionMeta: writeMeta,
  modelResult: { renderSuccess: renderExcelEditModelResult }
} satisfies ExcelSpec<z.infer<typeof excelEditSchema>, 'excel_edit', 'excel-write'>

export const EXCEL_TOOL_SPECS = [EXCEL_READ_TOOL_SPEC, EXCEL_EDIT_TOOL_SPEC] as const
