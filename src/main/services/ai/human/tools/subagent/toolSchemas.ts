import { z } from 'zod/v4'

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
