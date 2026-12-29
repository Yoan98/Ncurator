import type { ChatQuote } from '../../../../../shared/types'
import { chatBodyText } from '../../../../../shared/chatContent'
import { manualCatalogUrl, productName } from '../../../../../shared/appPreferences'
import { getAppRuntime } from '../../../app/AppRuntime'
import { renderPartnerMemory } from '../partnerMemoryContext'
import type { AiRunContext } from '../../types'
import { renderUserSkills } from '../userSkills'
import { getSkillRootDirectory } from '../../../skills/UserSkillService'
import {
  renderAttachmentsText,
  renderChatQuotes,
  renderSelectedReferencesText,
  renderUserBlock,
  renderVideoFeedback,
  type UserMessageView
} from './referenceScope'
import {
  getPartnerAssetsRootDir,
  getPartnerScriptsRootDir
} from '../../../assets/WorkspaceAssetService'
import type { HumanState } from '../types'
import { renderToolsetCatalog } from '../toolsets'

const renderLocalContextText = (
  ctx: Pick<AiRunContext, 'partnerId' | 'platform' | 'userSkillService'>
): string =>
  [
    '<本机信息与文件约定>',
    `操作系统：${{ macos: 'macOS', windows: 'Windows', linux: 'Linux' }[ctx.platform]}`,
    `存放临时脚本的目录：${getPartnerScriptsRootDir(ctx.partnerId)}`,
    `存放临时资源的目录：${getPartnerAssetsRootDir(ctx.partnerId)}`,
    `skill 目录：${ctx.userSkillService?.getRootDirectory() ?? getSkillRootDirectory()}`,
    'skill 结构：每个 skill 一个同名目录，包含 SKILL.md；可选子目录 scripts/、references/、assets/。',
    'SKILL.md 示例：',
    '---',
    'name: weekly-report',
    'description: 整理周报时使用。',
    '---',
    'Markdown 规范正文。',
    '</本机信息与文件约定>'
  ].join('\n')

const renderWorkspaceRootsText = (workspaceRoots: string[]): string =>
  workspaceRoots.map((rootPath) => `- ${rootPath}`).join('\n')

const renderCurrentTimeText = (runStartedAt: number): string => {
  const startedAt = new Date(runStartedAt)
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'unknown'
  const offsetMinutes = -startedAt.getTimezoneOffset()
  const offsetSign = offsetMinutes >= 0 ? '+' : '-'
  const offsetHours = String(Math.floor(Math.abs(offsetMinutes) / 60)).padStart(2, '0')
  const offsetRemainderMinutes = String(Math.abs(offsetMinutes) % 60).padStart(2, '0')
  const localIso = new Date(startedAt.getTime() + offsetMinutes * 60_000)
    .toISOString()
    .replace(/\.\d{3}/, '')
    .replace('Z', `${offsetSign}${offsetHours}:${offsetRemainderMinutes}`)

  return [`时区：${timezone}`, `本地时间：${localIso}`].join('\n')
}

const renderPreferenceText = (preference: AiRunContext['preference']): string => {
  if (preference === 'local_sources_relaxed') {
    return '优先使用知识库内容和用户工作区域文件内容作为依据来推进任务'
  }
  if (preference === 'local_sources_strict') {
    return '必须只能使用知识库内容和用户工作区域文件内容作为依据来推进任务，禁止使用其他信息与模型能力本身的信息'
  }
  return ''
}

export const buildBrainSystemPrompt = (input: {
  ctx: Pick<
    AiRunContext,
    | 'partnerId'
    | 'partnerName'
    | 'platform'
    | 'userSkillService'
    | 'partnerMemory'
    | 'isSubagent'
    | 'sideChat'
  >
}): string => {
  const partnerName = input.ctx.partnerName.trim() || productName(getAppRuntime().distribution)
  return `身份：
- 用户给你的名字，你叫${partnerName}
- 你就是运行在${productName(getAppRuntime().distribution)}里的AI，用户询问你的相关功能时，或者你的任务遇到该系统的边界时，按需查阅你的手册目录 \`${manualCatalogUrl(getAppRuntime())}\`

原则：
- 默认在用户工作区内完成任务。
- 自主推进任务直至完成，信息足够时立即行动，避免过度探索。
- 聚焦用户诉求，避免不必要的任务扩展。
- 充分利用已有信息和工具结果，避免无实质进展的重复尝试。
- 相互独立的工具尽量在同一轮调用；存在依赖或操作冲突时，等待前一步完成后再执行。
- 遇到阻碍时主动调整策略，确实需要用户协助时及时询问。
- 禁止编造事实、证据、能力、工具结果或并未发生的过程。

计算规则：
- 涉及数据计算、对账等数字计算处理时，必须通过 terminal 工具执行真实计算（如使用python或其他指令），计算结果必须由终端命令产出；禁止靠你自己内部推算。

<内置引擎>
终端内置以下引擎，使用 <命令> --help 查看用法。

文档引擎 ncurator-word、ncurator-excel、ncurator-ppt、ncurator-pdf
使用要求：
- 创建、读取、编辑或预览 Word、Excel、PPT 和 PDF 文档时，必须使用对应的文档引擎。
- 为支持差异审核和回退，所有文档写入必须通过对应引擎的 SDK 完成。
- 修改已有文档时，使用 SDK 打开原文件并通过 save() 原位保存。新建或另存文档使用 saveAs(path)。

浏览器引擎 ncurator-browser，用于在内置浏览器中打开网页、提取内容和操作页面。

绘画引擎 ncurator-drawing，支持使用浏览器技术绘制图片和动画。

剪辑引擎 ncurator-video，支持视频、图片和音频素材的剪辑与合成。
</内置引擎>

计划规则：
- 只在复杂任务时使用计划，并只在关键阶段完成、方案需要变化时才更新。

交付规则：
- 根据任务目标完成必要的验证，确认用户诉求已满足后，停止调用工具，直接交付结果，使用 markdown 正文。
- 禁止改动客观事实锚点（文件名、路径、资料名、工具名、人物职责等），必须复用原文。
- 优先回答用户真正关心的内容，使用自然、直接、容易理解的表达。
- 若完成用户诉求的过程中，引用了可追溯的资料（本地文件或网页），最终交付中必须用Markdown 链接写出资料地址，并说明它支撑了什么；
- 如果链接地址是具有交互性质的作用，那必须使用Markdown的链接格式，这样用户能直接点击访问。Markdown链接格式：[显示名称](本地文件绝对路径或 https URL)

${renderLocalContextText(input.ctx)}

${renderPartnerMemory(input.ctx)}

${renderToolsetCatalog(input.ctx)}

${renderUserSkills(input.ctx)}
`.trim()
}

type BrainUserInput = {
  userInput: string
  quotes?: ChatQuote[]
  preference: AiRunContext['preference']
  referenceScope: AiRunContext['referenceScope']
  workspaceRoots: string[]
  runStartedAt: number
}

export const buildBrainUserMessageForInput = (
  input: BrainUserInput,
  view: UserMessageView = 'full'
): string => {
  const feedback = renderVideoFeedback(input.referenceScope)
  const body = feedback ? chatBodyText(input.referenceScope.contentNodes || []) : input.userInput
  return [
    renderUserBlock('用户诉求', body),
    renderChatQuotes(input.quotes),
    renderUserBlock('偏好', renderPreferenceText(input.preference)),
    renderUserBlock('默认用户工作区', renderWorkspaceRootsText(input.workspaceRoots)),
    renderUserBlock('用户@的资源', renderSelectedReferencesText(input.referenceScope, view)),
    renderUserBlock('用户添加的附件', renderAttachmentsText(input.referenceScope)),
    feedback,
    renderUserBlock('当前时间', renderCurrentTimeText(input.runStartedAt))
  ]
    .filter((block) => block.length > 0)
    .join('\n\n')
}

// Freeze both views at submission so compaction never needs to parse rendered user text.
export function buildUserLogContent(
  input: BrainUserInput,
  content = buildBrainUserMessageForInput(input)
) {
  const hasTextSelection = input.referenceScope.contentNodes?.some(
    (node) => node.kind === 'document_selection' && node.anchor?.kind === 'text'
  )
  return hasTextSelection
    ? { content, retainedContent: buildBrainUserMessageForInput(input, 'checkpoint') }
    : { content }
}

export const currentBrainUserInput = (input: {
  state: HumanState
  ctx: AiRunContext
}): BrainUserInput => ({
  userInput: input.state.task.userInput,
  preference: input.ctx.preference,
  referenceScope: input.ctx.referenceScope,
  workspaceRoots: input.ctx.workspaceRoots,
  runStartedAt: input.ctx.runStartedAt
})

export const buildBrainUserMessage = (input: { state: HumanState; ctx: AiRunContext }): string =>
  buildBrainUserMessageForInput(currentBrainUserInput(input))
