import type { AiRunContext } from '../types'

export function renderPartnerMemory(
  ctx: Pick<AiRunContext, 'partnerId' | 'partnerMemory'> & { isSubagent?: boolean }
): string {
  if (!ctx.partnerMemory) return ''
  const { enabled, partner, global } = ctx.partnerMemory.get(ctx.partnerId)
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
      '在与用户的持续合作中，主动积累具有长期价值的记忆，让今后的合作更加默契、顺畅。',
      '根据实际情况主动使用 memory 新增、修正和整理记忆，保持记忆准确、精炼、有效。无需等待用户明确要求记住。'
    )
  }
  sections.push(
    partner.confirmed,
    '</长期记忆>',
    '出现冲突时，优先遵循用户本次明确要求，其次是「关于用户」中的明确要求，最后是「长期记忆」。'
  )
  return sections.join('\n')
}
