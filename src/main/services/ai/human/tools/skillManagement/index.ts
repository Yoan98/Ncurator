import { bindTool } from '../utils/bindTool'
import type { ToolFamilyDefinition } from '../types'
import { createToolEventEmitter } from '../utils/toolEvents'

export const skillManagementToolFamily: ToolFamilyDefinition = {
  familyId: 'skill-management',
  buildTools: ({ ctx, runId, taskId }) => {
    const emitter = createToolEventEmitter({ ctx, runId, taskId })
    return [
      bindTool('skill_list', {
        emitter,
        execute: async () => {
          ctx.checkCancelled()
          if (!ctx.userSkillService?.statusForPartner) throw new Error('技能配置服务不可用')
          return ctx.userSkillService.statusForPartner(ctx.partnerOwnerId ?? ctx.partnerId)
        }
      }),
      bindTool('skill_update', {
        emitter,
        execute: async ({ skills }) => {
          ctx.checkCancelled()
          if (!ctx.userSkillService?.configureForPartner) throw new Error('技能配置服务不可用')
          ctx.userSkillService.configureForPartner(ctx.partnerOwnerId ?? ctx.partnerId, skills)
          return {}
        }
      })
    ]
  }
}
