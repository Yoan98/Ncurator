import type { HumanToolSpec, ModelResultSpec } from '../types'
import { computerUseCodeSchema, computerUseReferenceSchema } from './toolSchemas'
import { readToolErrorMessage } from '../../shared/toolError'

const modelResult: ModelResultSpec = {
  renderSuccess: ({ data }) =>
    data && typeof data === 'object' && 'text' in data && typeof data.text === 'string' && data.text
      ? data.text
      : '已执行。',
  renderError: ({ data }) => readToolErrorMessage(data) || '电脑操作失败。'
}
const common = {
  familyId: 'computer-use' as const,
  toolsetIds: ['computer-use' as const],
  modelResult
}
export const COMPUTER_USE_TOOL_SPECS = [
  {
    ...common,
    name: 'cua_get_api_reference',
    inputSchema: computerUseReferenceSchema,
    promptSpec: { name: 'cua_get_api_reference', description: '查询当前平台的电脑操作 API 说明。' },
    resolveExecutionMeta: () => ({ mutability: 'read_only' as const })
  },
  {
    ...common,
    name: 'cua_run_code',
    inputSchema: computerUseCodeSchema,
    promptSpec: {
      name: 'cua_run_code',
      description: '通过 TypeScript 调用 cua API，查看和操作本机桌面应用。'
    },
    resolveExecutionMeta: () => ({ mutability: 'mutating' as const, resourceKey: 'desktop' })
  }
] as const satisfies readonly HumanToolSpec[]
