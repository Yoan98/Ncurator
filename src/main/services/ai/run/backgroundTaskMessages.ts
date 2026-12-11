import { pathToFileURL } from 'node:url'
import type { AppLocale } from '../../../../shared/appPreferences'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'

export const formatBackgroundTermination = (task: BackgroundTask, locale: AppLocale): string => {
  if (task.kind === 'terminal') {
    return locale === 'en'
      ? `The user terminated the terminal task (terminalId=${task.id}).`
      : `用户已终止终端任务（terminalId=${task.id}）。`
  }
  if (locale === 'en') {
    return task.kind === 'drawing'
      ? `The user terminated drawing task “${task.name}”.`
      : `The user terminated subagent “${task.name}”.`
  }
  return task.kind === 'drawing'
    ? `用户已终止绘画任务「${task.name}」。`
    : `用户已终止子 agent「${task.name}」。`
}

export const formatBackgroundResult = (task: BackgroundTask, locale: AppLocale): string => {
  const completed = task.status === 'completed'
  const drawing = task.kind === 'drawing'
  const english = locale === 'en'
  const subject = english
    ? `${drawing ? 'Drawing task' : 'Subagent'} “${task.name}”`
    : `${drawing ? '绘画伙伴' : '子 agent'}「${task.name}」`
  const status = english
    ? (completed ? ' is complete.' : ' failed.')
    : (completed ? (drawing ? '已完成。' : '已完成，交付如下。') : '执行失败。')
  const result = task.messages.findLast(message => message.kind === 'result')?.text
  const links = task.artifacts?.map(file => {
    const label = drawing
      ? file.capability === 'text_file'
        ? (english ? 'Open editable scene' : '打开可编辑场景')
        : (english ? 'View result' : '查看成品')
      : file.fileName.replace(/[\\[\]]/gu, '\\$&')
    return `[${label}](<${pathToFileURL(file.path).href}>)`
  }).join(' · ')
  return [subject + status, result, links].filter(Boolean).join('\n\n')
}
