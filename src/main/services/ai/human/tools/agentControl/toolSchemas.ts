import { z } from 'zod/v4'
import { humanPlanItemSchema } from '../../schema'

const skillNameSchema = z
  .string()
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  .max(64)

export const LIST_AGENT_SCHEMA = z.strictObject({})

const assignmentRule = '新建填 name，续接填 agentId，两者必须且只能提供一个'
const assignment = z
  .strictObject({
    name: z.string().trim().min(1).max(8).optional().describe('新子伙伴名称'),
    agentId: z.string().trim().min(1).optional().describe('已有子伙伴 ID'),
    instruction: z.string().trim().min(1).describe('完整工作指令')
  })
  .refine((a) => !!a.name !== !!a.agentId, assignmentRule)
  .describe(assignmentRule)

export const DELEGATE_TO_SUBAGENT_SCHEMA = z.strictObject({
  agents: z.array(assignment).min(1)
})

export const createLoadToolsetSchema = (names: readonly string[]) =>
  z.strictObject({
    toolsetNames: z.array(z.enum(names)).min(1)
  })

export const LOAD_SKILL_SCHEMA = z
  .object({
    skillNames: z.array(skillNameSchema).min(1).describe('当前伙伴 skill 目录中的名称')
  })
  .strict()

export const UPDATE_PLAN_SCHEMA = z.strictObject({
  plan: z.array(humanPlanItemSchema).min(1).describe('任务计划条目')
})

export const READ_IMAGE_SCHEMA = z.strictObject({
  paths: z.array(z.string().min(1)).min(1).max(10).describe('本地或远程图片路径')
})

export const ASK_USER_QUESTION_SCHEMA = z.strictObject({
  questions: z
    .array(
      z.strictObject({
        question: z.string().min(1).describe('向用户询问的信息'),
        options: z
          .array(
            z.strictObject({
              label: z.string().min(1).describe('用户看到的选项文字'),
              description: z.string().min(1).optional().describe('该方案的解释描述'),
              recommended: z.boolean().optional().describe('是否推荐该方案')
            })
          )
          .max(4)
          .optional()
          .describe('留空时用户可自由回答'),
        multiSelect: z.boolean().optional().describe('是否允许同时选择多个方案')
      })
    )
    .min(1)
    .max(3)
})

export type AskUserQuestionInput = z.infer<typeof ASK_USER_QUESTION_SCHEMA>

export type { ReadImageItem, ReadImageOutput, UpdatePlanOutput } from './outputTypes'

const memoryRule = 'append 只填写 content，edit 只填写 edits'
export const MEMORY_SCHEMA = z
  .strictObject({
    action: z.enum(['append', 'edit']).describe(memoryRule),
    content: z.string().min(1).optional().describe('换行追加的内容'),
    edits: z
      .array(
        z.strictObject({
          oldText: z.string().min(1).describe('被替换的唯一原文片段'),
          newText: z.string().describe('替换后的文字，空字符串表示删除')
        })
      )
      .min(1)
      .optional()
      .describe('每项必须唯一匹配且互不重叠')
  })
  .refine(
    (a) =>
      a.action === 'append'
        ? a.content !== undefined && !a.edits
        : !!a.edits && a.content === undefined,
    memoryRule
  )
