import type { UserSkillService } from '../../skills/UserSkillService'
import { MAX_USER_SKILL_BODY_BYTES } from '../../../../shared/userSkills'
import type { AiRunContext } from '../types'

export type UserSkillReader = Pick<UserSkillService, 'listEnabled' | 'loadEnabled'>
export type UserSkillAccess = UserSkillReader &
  Pick<UserSkillService, 'getRootDirectory'> &
  Partial<Pick<UserSkillService, 'statusForPartner' | 'configureForPartner'>>
export type LoadedUserSkill = ReturnType<UserSkillReader['loadEnabled']>

export const isSkillName = (name: string): boolean =>
  /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) && name.length <= 64

export const loadCurrentUserSkills = (
  ctx: Pick<AiRunContext, 'partnerId' | 'partnerOwnerId' | 'userSkillService'>,
  names: readonly string[]
): LoadedUserSkill[] => {
  if (!ctx.userSkillService) return []
  const enabled = ctx.userSkillService.listEnabled(ctx.partnerOwnerId ?? ctx.partnerId)
  const requested = [...new Set(names)].filter((name) =>
    enabled.some((skill) => skill.name === name)
  )
  if (!requested.length) return []
  const current = enabled.map((skill) =>
    ctx.userSkillService!.loadEnabled(ctx.partnerOwnerId ?? ctx.partnerId, skill.name)
  )
  const bytes = current.reduce((sum, item) => sum + Buffer.byteLength(item.body, 'utf8'), 0)
  if (bytes > MAX_USER_SKILL_BODY_BYTES)
    throw new Error('技能说明超过 64 KiB，请调整已启用的技能后再继续')
  const loaded = requested.map((name) => current.find((item) => item.skill.name === name)!)
  return loaded
}

const attribute = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

export const renderUserSkills = (
  ctx: Pick<AiRunContext, 'partnerId' | 'partnerOwnerId' | 'userSkillService'>,
  loaded: readonly LoadedUserSkill[] = []
): string => {
  const skills = (
    ctx.userSkillService?.listEnabled(ctx.partnerOwnerId ?? ctx.partnerId) || []
  ).filter((skill) => skill.description)
  if (!skills.length) return ''
  return [
    '<skill目录>',
    'skill 提供任务说明，通过 load_skill 按名称加载。',
    '',
    '可用 skill：',
    ...[...skills]
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
      .map(({ name, description }) => `- ${name}：${description}`),
    ...(loaded.length
      ? [
          '',
          '已加载 skill：',
          '',
          loaded
            .map(
              ({ skill, body, resourceBase }) =>
                `<skill\n  name="${attribute(skill.name)}"\n  resourceBase="${attribute(resourceBase)}"\n>\n${body}\n</skill>`
            )
            .join('\n\n')
        ]
      : []),
    '</skill目录>'
  ].join('\n')
}
