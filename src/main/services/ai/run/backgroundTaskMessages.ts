import { pathToFileURL } from 'node:url'
import type { AppLocale } from '../../../../shared/appPreferences'
import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'

export const formatBackgroundTermination = (task: BackgroundTask, locale: AppLocale): string => {
  if (task.kind === 'terminal') {
    return locale === 'en'
      ? `The user terminated the terminal task (terminalId=${task.id}).`
      : `用户已终止终端任务（terminalId=${task.id}）。`
  }
  return locale === 'en'
    ? `The user terminated subagent “${task.name}”.`
    : `用户已终止子 agent「${task.name}」。`
}

export const formatBackgroundResult = (task: BackgroundTask, locale: AppLocale): string => {
  const completed = task.status === 'completed'
  const english = locale === 'en'
  const subject = english ? `Subagent “${task.name}”` : `子 agent「${task.name}」`
  const status = english
    ? completed
      ? ' is complete.'
      : ' failed.'
    : completed
      ? '已完成，交付如下。'
      : '执行失败。'
  const result = task.messages.findLast((message) => message.kind === 'result')?.text
  const links = task.artifacts
    ?.map((file) => {
      const label = file.fileName.replace(/[\\[\]]/gu, '\\$&')
      return `[${label}](<${pathToFileURL(file.path).href}>)`
    })
    .join(' · ')
  return [subject + status, result, links].filter(Boolean).join('\n\n')
}

export const backgroundTaskInput = (
  task: BackgroundTask,
  locale: AppLocale,
  format: typeof formatBackgroundResult
) => ({
  input: format(task, 'zh-CN'),
  ...(locale === 'en' && { displayInput: format(task, locale) })
})
