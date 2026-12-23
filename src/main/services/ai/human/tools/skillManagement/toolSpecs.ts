import type { FamilyToolSpecs } from '../types'
import { renderSkillConfigModelResult } from '../../shared/modelToolResultRenderers'
import { SKILL_LIST_SCHEMA, SKILL_UPDATE_SCHEMA } from './toolSchemas'

const modelResult = { renderSuccess: renderSkillConfigModelResult }

export const skillManagementToolSpecs = {
  skill_list: {
    description: '查询当前伙伴可配置的技能及启用状态。',
    inputSchema: SKILL_LIST_SCHEMA,
    modelResult
  },
  skill_update: {
    description: '批量调整当前伙伴的技能启用状态，未列出的技能不变，整批提交或整批失败。',
    inputSchema: SKILL_UPDATE_SCHEMA,
    modelResult
  }
} as const satisfies FamilyToolSpecs<'skill-management'>
