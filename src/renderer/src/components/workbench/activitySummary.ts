import { readImagePathsFromInput } from '../../../../shared/workbench/readImageThumbUtils'
import type { AssistantApprovalReview } from '../../../../shared/workbench/approvalReview'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { getRuntimeToolsetDisplayName } from '../../../../shared/runtimeCapabilities'
import { localizeSystemText } from '../../i18n/systemText'
import { t } from '../../i18n'
import { toolAction, groupIcon, detailIcon } from './activityGroup'
import type { ActivityEntry } from './assistantTimeline'
import type { AssistantProcessGroupItem, AssistantRichTextSegment } from './types'
import { getProcessText, resolveQuestionInteraction } from './utils'
import type { ActivityGlyph } from './ActivityIcon'

type Item = AssistantProcessGroupItem
export const getActivityItemText = (
  item: AssistantProcessGroupItem,
  command?: string
): AssistantRichTextSegment[] => {
  if (command && !item.terminalReviewState)
    return [...getProcessText(item), { text: ' ' }, { text: command, param: true }]
  const action = toolAction(item)
  if (
    action === 'scheduled_task_create' ||
    action === 'update_schedule' ||
    action === 'delete_schedule'
  ) {
    const name = item.input && 'name' in item.input ? item.input.name : undefined
    const label = t(($) => $.activity[action].detail)
    return typeof name === 'string' && name.trim()
      ? [{ text: label + ' ' }, { text: name, param: true }]
      : [{ text: label }]
  }
  if (action === 'memory' || action === 'memory_edit' || action === 'list_agent')
    return [{ text: t(($) => $.activity[action].detail) }]
  if (!item.terminalReviewState) return getProcessText(item)
  const prefix = {
    reviewing: t(($) => $.workbench.reviewingCommand),
    ready_to_execute: t(($) => $.workbench.approvedPreparingCommand),
    waiting_approval: t(($) => $.workbench.waitingForApprovalOfCommand),
    not_executed: t(($) => $.workbench.commandDidNotRun)
  }[item.terminalReviewState]
  const commandSegments = command ? [{ text: command, param: true }] : item.runningText.slice(1)
  return [
    { text: prefix },
    ...(commandSegments.length > 0
      ? commandSegments
      : [{ text: t(($) => $.workbench.terminalCommand) }])
  ]
}

export function inputTerminalTask(item: Item, tasks?: ReadonlyMap<string, BackgroundTask>) {
  if (item.toolName !== 'terminal_write_stdin') return
  const id = item.input && 'terminalId' in item.input ? item.input.terminalId : undefined
  const task = typeof id === 'string' ? tasks?.get(id) : undefined
  return task?.kind === 'terminal' ? task : undefined
}

export function terminalCommand(item: Item, tasks?: ReadonlyMap<string, BackgroundTask>) {
  return inputTerminalTask(item, tasks)
    ?.messages.find((m) => m.kind === 'request')
    ?.text.trim()
    .replace(/\s+/gu, ' ')
}

function loadNames(item: Item, successfulOnly = false) {
  const input = item.input as
    | { loadingSuccessfulNames?: string[]; skillNames?: string[]; toolsetNames?: string[] }
    | undefined
  const names =
    (successfulOnly ? input?.loadingSuccessfulNames : undefined) ??
    input?.skillNames ??
    input?.toolsetNames
  return Array.isArray(names) ? names.filter((v) => typeof v === 'string') : []
}

function currentAction(item: Item, tasks?: ReadonlyMap<string, BackgroundTask>) {
  const action = toolAction(item)
  const label = t(($) => $.activity[action].running)
  const input = item.input
  if (action === 'act' || action === 'observe' || action === 'extract') {
    const instruction = input && 'instruction' in input ? input.instruction : undefined
    if (typeof instruction !== 'string' || !instruction.trim()) return label
    // Observed controls may be named by a noun phrase instead of an action.
    const description = instruction.trim().replace(/^正在/u, '').replace(/。$/u, '')
    const method = action === 'act' && input && 'method' in input ? input.method : undefined
    // A control's description can mention another action, e.g. a button revealed by hovering.
    if (method === 'click' || method === 'hover' || method === 'fill') {
      const verbs = {
        click: /^(?:点击|单击|打开|关闭|展开|切换|选择)/u,
        hover: /^悬停/u,
        fill: /^(?:填写|输入(?!框))/u
      }
      const target = description.split('，')[0]
      if (!verbs[method].test(target))
        return [t(($) => $.activity.browserMethods[method]), target].join(' ')
      return t(($) => $.activity.browserInstruction, { instruction: target })
    }
    if (
      /^(?:打开|查看|读取|提取|点击|悬停|填写|输入|搜索|选择|切换|查找|展开|关闭|滚动|获取|检查)/u.test(
        description
      )
    )
      return t(($) => $.activity.browserInstruction, { instruction: description })
    return [label, description].join(' · ')
  }
  // Use display parameters only. Never put edit bodies, scripts or raw tool input in a title.
  function target() {
    if (action === 'load_toolset' || action === 'load_skill') {
      return loadNames(item)
        .map((name) => {
          const toolset = action === 'load_toolset' && getRuntimeToolsetDisplayName(name)
          return toolset ? localizeSystemText(toolset) : name
        })
        .join('、')
    }
    if (item.toolName?.startsWith('scheduled_task_') && input && 'name' in input)
      return typeof input.name === 'string' ? input.name : ''
    if (item.toolName === 'terminal_write_stdin') return terminalCommand(item, tasks)
    if (
      (action === 'navigate' || action === 'fetch') &&
      input &&
      'url' in input &&
      typeof input.url === 'string'
    )
      return input.url
    const param = item.runningText.find((part) => part.param)?.text
    if (param && param === item.targetLabel) return param.split(/[\\/]/u).at(-1)
    return param
  }
  return [label, target()?.trim()].filter(Boolean).join(' ')
}

function summary(
  entry: ActivityEntry,
  items: Item[],
  imageCount: number,
  reviews: readonly AssistantApprovalReview[],
  terminalTasks?: ReadonlyMap<string, BackgroundTask>
) {
  const category = entry.category
  const n = entry.rows.length
  const last = items.at(-1)
  if (category === 'terminalStopped') return t(($) => $.activity.terminal_close.done, { count: n })
  if (category === 'failed' || category === 'finished' || category === 'stopped')
    return t(($) => $.activity[category], { count: n })
  if (category === 'delegate_to_subagent') {
    const children = entry.rows.filter((row) => row.kind === 'child')
    const dispatched = children.filter((r) => r.child.failurePhase !== 'startup')
    if (!dispatched.length) return t(($) => $.activity.unstarted)
    const resumed = dispatched.filter((r) => r.resume).length
    if (resumed && resumed < dispatched.length)
      return t(($) => $.activity.continued, { count: dispatched.length })
    return t(($) => $.activity[resumed ? 'resume' : 'delegate_to_subagent'].done, {
      count: dispatched.length
    })
  }
  if (!last) return t(($) => $.activity.unnamed.done)
  const actions = items.map(toolAction)
  const mixed = new Set(actions).size > 1
  const action = toolAction(last)
  const done = (key: ReturnType<typeof toolAction>, count = n) =>
    t(($) => $.activity[key].done, { count })
  switch (category) {
    case 'terminal': {
      const commands = items.filter((i) => i.toolName === 'terminal_run')
      const issued = commands.filter(
        (i) =>
          i.terminalReviewState !== 'not_executed' &&
          (i.status === 'completed' || terminalTasks?.has(i.id))
      )
      if (commands.length && !issued.length) return t(($) => $.activity.notRun)
      if (issued.length) return done('terminal_run', issued.length)
      if (items.every((item) => item.terminalReviewState === 'not_executed'))
        return t(($) => $.activity.notRun)
      const interactions = actions.filter((a) => a !== 'terminal_write_stdin')
      return interactions.length
        ? done(interactions.at(-1)!, interactions.filter((a) => a === interactions.at(-1)).length)
        : done('terminal_write_stdin')
    }
    case 'ask_user_question': {
      const interaction = resolveQuestionInteraction(last)
      const count = interaction?.answers?.length || 0
      if (!count) return t(($) => $.activity.ended)
      return count > 1 ? t(($) => $.activity.questions, { count }) : done('ask_user_question')
    }
    case 'computer-use': {
      const consent = reviews.findLast((r) => r.toolCallId === last.id && r.computerUse)
      if (consent?.action === 'guide') return t(($) => $.activity.guided)
      if (consent?.action === 'reject') return t(($) => $.activity.denied)
      const operations = actions.filter((a) => a === 'cua_run_code').length
      if (operations) return done('cua_run_code', operations)
      break
    }
    case 'read_image':
      return done('read_image', imageCount || n)
    case 'load_skill':
    case 'load_toolset': {
      const count = new Set(items.flatMap((item) => loadNames(item, true))).size
      if (!count && items.every((i) => i.status === 'failed'))
        return t(($) => $.activity.loadingFailed)
      return done(action, count || n)
    }
    case 'web':
      if (mixed) return t(($) => $.activity.webBoth)
      if (n > 1)
        return t(($) => $.activity[action === 'fetch' ? 'fetchMany' : 'webMany'], { count: n })
      break
    case 'browser':
      if (n > 1)
        return t(($) => $.activity[!mixed && action === 'navigate' ? 'openMany' : 'browse'], {
          count: n
        })
      break
    case 'kb-retrieval':
      if (mixed) return done('kb_search')
      break
    case 'memory':
      if (mixed) return t(($) => $.activity.memories)
      break
    case 'scheduled-tasks':
      if (mixed) return t(($) => $.activity.schedule)
      break
    case 'skill-management':
      if (mixed) return done('configure')
      break
    case 'text-file': {
      const completed = items.filter((item) => item.status === 'completed')
      if (!completed.length) return t(($) => $.activity.attemptedFiles)
      const count = new Set(completed.map((item) => item.targetLabel || item.id)).size
      const first = toolAction(completed[0])
      if (completed.every((item) => toolAction(item) === first)) return done(first, count)
      return t(($) => $.activity.processed, { count })
    }
  }
  return done(action)
}

export function activityHeader(
  entry: ActivityEntry,
  tasks: ReadonlyMap<string, BackgroundTask> | undefined,
  reviews: readonly AssistantApprovalReview[],
  active: boolean,
  terminalTasks?: ReadonlyMap<string, BackgroundTask>
) {
  const items = entry.rows.flatMap((row) => (row.kind === 'tool' ? [row.item] : []))
  const paths =
    entry.category === 'read_image' ? items.flatMap((i) => readImagePathsFromInput(i.input)) : []
  const latest = items.at(-1)
  const background = entry.rows.some(
    (row) =>
      row.kind === 'child' &&
      (tasks?.get(row.child.childRunId || '')?.status ?? row.child.status) === 'running'
  )
  const reviewing = items.filter((i) => i.terminalReviewState === 'reviewing').length
  const consent = entry.consent
  // Running uses the latest tool's own icon; the group icon marks the finished summary.
  const icon = groupIcon(entry.category)
  const liveIcon = latest ? detailIcon(entry.category, latest) : icon
  const header = (text: string, glyph: ActivityGlyph, animate: boolean, shimmer = false) => ({
    text,
    glyph,
    animate,
    shimmer,
    reviewing
  })
  if (entry.waitingApproval) {
    if (!consent)
      return header(
        t(($) => $.activity.approval),
        'approval',
        true
      )
    const label =
      consent.kind === 'application'
        ? t(($) => $.activity.waitingApp, { name: consent.name })
        : consent.kind === 'permissions'
          ? t(($) => $.activity.waitingSystem)
          : t(($) => $.activity.waitingKeys)
    return header(label, 'shield', true)
  }
  if (entry.waitingInteraction)
    return header(
      t(($) => $.activity.ask_user_question.running),
      'question',
      true
    )
  if (active && reviewing)
    return header(
      reviewing === 1
        ? t(($) => $.workbench.reviewingTerminalCommand)
        : t(($) => $.activity.batch, { count: reviewing }),
      'inspect',
      true,
      true
    )
  // The timeline owns liveness. A result can arrive well before the next visible event.
  if (
    active &&
    latest &&
    entry.category !== 'delegate_to_subagent' &&
    entry.category !== 'ask_user_question' &&
    latest.terminalReviewState !== 'waiting_approval' &&
    latest.terminalReviewState !== 'not_executed' &&
    !(
      entry.category === 'computer-use' &&
      reviews.some((r) => r.toolCallId === latest.id && r.computerUse && r.action !== 'approve')
    )
  ) {
    return header(currentAction(latest, tasks), liveIcon, true, true)
  }
  return header(summary(entry, items, paths.length, reviews, terminalTasks), icon, background)
}
