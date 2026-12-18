import { readImagePathsFromInput } from '../../../../shared/workbench/readImageThumbUtils'
import type { AssistantApprovalReview } from '../../../../shared/workbench/approvalReview'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { isActivityItemRunning } from '../../../../shared/assistantProcessLiveness'
import { t } from '../../i18n'
import { toolAction, groupIcon } from './activityGroup'
import type { ActivityEntry } from './assistantTimeline'
import type { AssistantProcessGroupItem } from './types'
import { resolveQuestionInteraction } from './utils'
import type { ActivityGlyph } from './ActivityIcon'

type Item = AssistantProcessGroupItem
function countTargets(items: Item[]) {
  return new Set(items.map((i) => i.targetLabel || i.id)).size
}
function countNames(items: Item[]) {
  const names = items.flatMap((item) => {
    const input = item.input as
      | { loadingSuccessfulNames?: string[]; skillNames?: string[]; toolsetNames?: string[] }
      | undefined
    const values = input?.loadingSuccessfulNames ?? input?.skillNames ?? input?.toolsetNames
    return Array.isArray(values) ? values.filter((v) => typeof v === 'string') : []
  })
  return new Set(names).size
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
  if (category === 'terminalStopped') return t(($) => $.activity.terminal_stop.done, { count: n })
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
      const issued = commands.filter((i) =>
        i.terminalReviewState !== 'not_executed' && (i.status === 'completed' || terminalTasks?.has(i.id))
      )
      if (commands.length && !issued.length) return t(($) => $.activity.notRun)
      if (issued.length) return done('terminal_run', issued.length)
      break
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
      const count = countNames(items)
      if (!count && items.every((i) => i.status === 'failed'))
        return t(($) => $.activity.loadingFailed)
      return done(action, count || n)
    }
    case 'web_search':
      if (mixed) return t(($) => $.activity.webBoth)
      if (n > 1)
        return t(($) => $.activity[action === 'fetch' ? 'fetchMany' : 'webMany'], { count: n })
      break
    case 'browser_use':
      if (n > 1)
        return t(($) => $.activity[!mixed && action === 'navigate' ? 'openMany' : 'browse'], {
          count: n
        })
      break
    case 'text-file':
      return mixed
        ? t(($) => $.activity.processed, { count: countTargets(items) })
        : done(action, countTargets(items))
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
    case 'docx-read':
    case 'docx-write':
    case 'pdf-read':
    case 'ppt-read':
    case 'ppt-write':
    case 'excel-read':
    case 'excel-write': {
      const documentActions = {
        'docx-read': 'docx_read_nodes',
        'docx-write': 'docx_content_edit',
        'pdf-read': 'pdf_read_pages',
        'ppt-read': 'ppt_read_slides',
        'ppt-write': 'ppt_edit',
        'excel-read': 'excel_range',
        'excel-write': 'excel_edit'
      } as const
      if (category === 'excel-read' && mixed)
        return t(($) => $.activity.workbooks, { count: countTargets(items) })
      return done(mixed ? documentActions[category] : action, countTargets(items))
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
  const current = items.findLast(isActivityItemRunning)
  const background = entry.rows.some(
    (row) =>
      row.kind === 'child' &&
      (tasks?.get(row.child.childRunId || '')?.status ?? row.child.status) === 'running'
  )
  const reviewing = items.filter((i) => i.terminalReviewState === 'reviewing').length
  const consent = entry.consent
  const icon = groupIcon(entry.category)
  const header = (text: string, glyph: ActivityGlyph, animate: boolean, shimmer = false) => ({
    text,
    glyph,
    animate,
    shimmer,
    paths,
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
  if (reviewing)
    return header(
      reviewing === 1
        ? t(($) => $.workbench.reviewingTerminalCommand)
        : t(($) => $.activity.batch, { count: reviewing }),
      'inspect',
      true,
      true
    )
  if (current && !current.interaction?.answers?.length) {
    const action = toolAction(current)
    return header(
      t(($) => $.activity[action].running),
      icon,
      true,
      entry.category !== 'ask_user_question'
    )
  }
  return header(
    summary(entry, items, paths.length, reviews, terminalTasks),
    icon,
    background ||
      (active &&
        entry.category !== 'delegate_to_subagent' &&
        entry.category !== 'ask_user_question' &&
        items.length > 0)
  )
}
