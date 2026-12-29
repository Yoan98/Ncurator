import type { Locator, Page } from 'playwright'
import {
  fillScheduledTaskTime,
  getWorkbenchLocator,
  scheduledTaskSelectors,
  selectScheduledTaskPartner,
  setWorkbenchInput,
  waitForScheduledTaskDrawerClosed
} from './workbench'

// Start from the task list. Keep the default daily cycle and enable switch.
export async function createDailyTaskThroughUi(
  page: Page,
  task: { name: string; description: string; partnerId: string; hhmm: string }
) {
  await getWorkbenchLocator(page, scheduledTaskSelectors.addButton).click()
  await getWorkbenchLocator(page, scheduledTaskSelectors.formName).fill(task.name)
  await setWorkbenchInput(page, task.description, scheduledTaskSelectors.formDescriptionInput)
  await selectScheduledTaskPartner(page, task.partnerId)
  await fillScheduledTaskTime(page, task.hhmm)
  await getWorkbenchLocator(page, scheduledTaskSelectors.formSave).click()
  await waitForScheduledTaskDrawerClosed(page)
}

export const readPartnerListMetrics = (list: Locator) =>
  list.evaluate((element) => {
    element.scrollTop = 0
    const style = getComputedStyle(element)
    const listRect = element.getBoundingClientRect()
    const fullyVisibleOptionCount = [...element.querySelectorAll('button[data-testid]')].filter(
      (option) => {
        const optionRect = option.getBoundingClientRect()
        return optionRect.top >= listRect.top - 0.5 && optionRect.bottom <= listRect.bottom + 0.5
      }
    ).length
    return {
      maxHeight: style.maxHeight,
      overflowY: style.overflowY,
      scrollHeight: element.scrollHeight,
      clientHeight: element.clientHeight,
      fullyVisibleOptionCount
    }
  })
