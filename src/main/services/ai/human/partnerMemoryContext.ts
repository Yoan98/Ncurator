import type { AiRunContext } from '../types'

export function renderPartnerMemory(
  ctx: Pick<AiRunContext, 'partnerId' | 'partnerOwnerId' | 'partnerMemory'> & {
    isSubagent?: boolean
  }
): string {
  if (!ctx.partnerMemory) return ''
  const { enabled, partner, global } = ctx.partnerMemory.get(ctx.partnerOwnerId ?? ctx.partnerId)
  if (!enabled) return ''
  const sections = [
    '<关于用户>',
    '用户主动提供的长期信息与要求，在合作过程中应当遵循。',
    global.confirmed,
    '</关于用户>',
    '',
    '<长期记忆>'
  ]
  if (!ctx.isSubagent) {
    sections.push(
      '在与用户的持续合作中，主动通过使用 memory工具来修正，整理和积累具有长期价值的记忆，让今后的合作更加默契、顺畅并让长期记忆准确、精炼、有效。'
    )
  }
  sections.push(
    partner.confirmed,
    '</长期记忆>',
    '出现冲突时，优先遵循用户本次明确要求，其次是「关于用户」中的明确要求，最后是「长期记忆」。'
  )
  return sections.join('\n')
}
