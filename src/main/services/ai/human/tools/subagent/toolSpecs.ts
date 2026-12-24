import type { FamilyToolSpecs } from '../types'
import { renderDelegateToSubagentModelResult } from '../../shared/modelToolResultRenderers'
import { DELEGATE_TO_SUBAGENT_SCHEMA, LIST_AGENT_SCHEMA } from './toolSchemas'

export const subagentToolSpecs = {
  delegate_to_subagent: {
    description: '批量派发子任务，结果稍后送达。',
    inputSchema: DELEGATE_TO_SUBAGENT_SCHEMA,
    modelResult: { renderSuccess: renderDelegateToSubagentModelResult }
  },
  list_agent: {
    description: '查询当前伙伴的子伙伴 ID、名称、原任务和状态。',
    inputSchema: LIST_AGENT_SCHEMA,
    modelResult: { renderSuccess: ({ data }) => JSON.stringify(data) }
  }
} as const satisfies FamilyToolSpecs<'subagent'>
