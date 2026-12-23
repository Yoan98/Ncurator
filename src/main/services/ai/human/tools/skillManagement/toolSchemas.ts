import { z } from 'zod/v4'
export const SKILL_LIST_SCHEMA = z.strictObject({})
export const SKILL_UPDATE_SCHEMA = z.strictObject({
  skills: z
    .array(
      z.strictObject({
        name: z
          .string()
          .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
          .max(64)
          .describe('Skill 名称'),
        enabled: z.boolean().describe('是否启用')
      })
    )
    .min(1)
    .max(1000)
    .superRefine((skills, ctx) => {
      const names = new Set<string>()
      skills.forEach(({ name }, index) => {
        if (names.has(name))
          ctx.addIssue({ code: 'custom', path: [index, 'name'], message: '技能名称重复' })
        names.add(name)
      })
    })
    .describe('每个技能名称只能出现一次')
})
