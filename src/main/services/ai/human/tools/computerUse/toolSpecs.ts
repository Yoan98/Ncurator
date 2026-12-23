import type { FamilyToolSpecs, ModelResultSpec } from '../types'
import { computerUseCodeSchema, computerUseReferenceSchema } from './toolSchemas'
import { readToolErrorMessage } from '../../shared/toolError'

const modelResult: ModelResultSpec = {
  renderSuccess: ({ data }) =>
    data && typeof data === 'object' && 'text' in data && typeof data.text === 'string' && data.text
      ? data.text
      : '已执行。',
  renderError: ({ data }) => readToolErrorMessage(data) || '电脑操作失败。'
}

export const computerUseToolSpecs = {
  cua_get_api_reference: {
    description: '查询当前平台的电脑操作 API 说明。',
    inputSchema: computerUseReferenceSchema,
    modelResult
  },
  cua_run_code: {
    description: '通过 TypeScript 调用 cua API，查看和操作本机桌面应用。',
    inputSchema: computerUseCodeSchema,
    modelResult
  }
} as const satisfies FamilyToolSpecs<'computer-use'>
