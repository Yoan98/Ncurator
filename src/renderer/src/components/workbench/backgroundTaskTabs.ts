import type { BackgroundTask } from '../../../../shared/workbench/backgroundTasks'
import { t } from '../../i18n'
import type { WorkbenchResourceTab } from './types'

export type BackgroundTab = { task: BackgroundTask; title: string }

// Only unnamed terminals have a position-based label. Identity always comes from taskId.
export function resolveBackgroundTabs(
  tabs: readonly WorkbenchResourceTab[],
  tasks: readonly BackgroundTask[] = []
) {
  const byId = new Map(tasks.map((task) => [task.id, task]))
  const result = new Map<string, BackgroundTab>()
  let unnamed = 0
  for (const tab of tabs) {
    if (tab.state.kind !== 'background_task') continue
    const task = byId.get(tab.state.taskId)
    if (!task) continue
    const title =
      task.kind === 'terminal'
        ? task.description?.trim() ||
          t(($) => $.workbench.backgroundTasks.terminalTab, { number: ++unnamed })
        : tab.title
    result.set(task.id, { task, title })
  }
  return result
}
