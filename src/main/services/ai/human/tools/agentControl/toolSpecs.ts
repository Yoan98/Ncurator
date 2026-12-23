import type { FamilyToolSpecs } from '../types'
import { loadableToolsets } from '../../toolsets'
import {
  renderAskUserQuestionModelResult,
  renderDelegateToSubagentModelResult,
  renderLoadToolsetModelResult,
  renderLoadSkillModelResult,
  renderPlanUpdateModelResult,
  renderReadImageModelResult
} from '../../shared/modelToolResultRenderers'
import {
  MEMORY_SCHEMA,
  DELEGATE_TO_SUBAGENT_SCHEMA,
  LIST_AGENT_SCHEMA,
  createLoadToolsetSchema,
  LOAD_SKILL_SCHEMA,
  READ_IMAGE_SCHEMA,
  UPDATE_PLAN_SCHEMA,
  ASK_USER_QUESTION_SCHEMA
} from './toolSchemas'

export const agentControlToolSpecs = {
  ask_user_question: {
    description: '遇到不确定情况或需要用户协助时，必须向用户提问。',
    inputSchema: ASK_USER_QUESTION_SCHEMA,
    modelResult: { renderSuccess: renderAskUserQuestionModelResult }
  },
  load_toolset: {
    description: '加载按需工具组，下一轮可用。',
    inputSchema: (ctx) => createLoadToolsetSchema(loadableToolsets(ctx)),
    modelResult: { renderSuccess: renderLoadToolsetModelResult }
  },
  load_skill: {
    description: '加载技能说明和资源目录。',
    inputSchema: LOAD_SKILL_SCHEMA,
    modelResult: {
      renderSuccess: renderLoadSkillModelResult
    }
  },
  update_plan: {
    description: '更新当前任务的执行计划。',
    inputSchema: UPDATE_PLAN_SCHEMA,
    modelResult: { renderSuccess: renderPlanUpdateModelResult }
  },
  read_image: {
    description: '按输入顺序将图片加入主模型上下文。',
    inputSchema: READ_IMAGE_SCHEMA,
    supportsParallel: true,
    modelResult: { renderSuccess: renderReadImageModelResult }
  },
  delegate_to_subagent: {
    description: '批量派发子任务，结果稍后送达。',
    inputSchema: DELEGATE_TO_SUBAGENT_SCHEMA,
    modelResult: { renderSuccess: renderDelegateToSubagentModelResult }
  },
  list_agent: {
    description: '查询当前伙伴的子伙伴 ID、名称、原任务和状态。',
    inputSchema: LIST_AGENT_SCHEMA,
    modelResult: { renderSuccess: ({ data }) => JSON.stringify(data) }
  },
  memory: {
    description: '提交长期记忆修改，待用户确认后生效。',
    inputSchema: MEMORY_SCHEMA,
    modelResult: { renderSuccess: () => '修改已提交，待用户确认。' }
  }
} as const satisfies FamilyToolSpecs<'agent-control'>
