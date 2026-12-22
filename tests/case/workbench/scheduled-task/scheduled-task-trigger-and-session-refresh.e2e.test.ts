import { describe, it } from 'vitest'
import { runE2ECase } from '../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  createPartnerThroughWorkbenchUi,
  fillScheduledTaskTime,
  getWorkbenchLocator,
  openScheduledTasksView,
  scheduledTaskSelectors,
  selectScheduledTaskPartner,
  selectWorkbenchModel,
  setWorkbenchInput,
  setupWorkbenchWithTempWorkspace,
  waitForScheduledTaskDrawerClosed,
  workbenchSelectors
} from '../../../harness/e2e/workbench'
import type { ChatMessage, PartnerListItem, ScheduledTask } from '../../../../src/shared/types'

const CASE_ID = 'scheduled-task-trigger-and-session-refresh'
const TASK_PROMPT = '定时任务触发验证，请只回复 ok。'
const VIEWING_DRAFT = '这是查看伙伴尚未发送的草稿'

const padTimePart = (value: number): string => String(value).padStart(2, '0')

/** Pick an HH:MM far enough ahead that fill → save → enable cannot miss the slot. */
const upcomingDailyHhmm = (bufferMs = 120_000): string => {
  const next = new Date(Date.now() + bufferMs)
  return `${padTimePart(next.getHours())}:${padTimePart(next.getMinutes())}`
}

const listPartners = async (page: import('playwright').Page): Promise<PartnerListItem[]> =>
  (await page.evaluate(async () => await window.api.partnerList())) as PartnerListItem[]

const listTasks = async (page: import('playwright').Page): Promise<ScheduledTask[]> =>
  (await page.evaluate(async () => await window.api.scheduledTaskList())) as ScheduledTask[]

const listPartnerMessages = async (
  page: import('playwright').Page,
  partnerId: string
): Promise<ChatMessage[]> =>
  page.evaluate(async (id) => {
    const opened = await window.api.partnerOpen({ partnerId: id, limit: 50 })
    return opened.messages || []
  }, partnerId)

describe('workbench scheduled-task e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          'ST-RUN-001-AC1',
          'ST-RUN-001-AC2',
          'ST-VIEW-001-AC2',
          'ST-RUN-002-AC1',
          'ST-RUN-002-AC2',
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'scheduled-task',
        groups: [],
        description: '创建未来分钟触发的定时任务后，向绑定伙伴追加消息并发送，不切换当前查看伙伴。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID,
            workspaceName: `Workbench ${CASE_ID}`,
            createPartner: false
          })
          await createPartnerThroughWorkbenchUi(page, '定时任务目标伙伴')
          await selectWorkbenchModel(page, setup.env.modelName)
          await page.waitForTimeout(2_000)
          await createPartnerThroughWorkbenchUi(page, '当前查看伙伴')

          const partnersBefore = await listPartners(page)
          const targetPartner = partnersBefore.find((item) => item.name === '定时任务目标伙伴')
          const viewingPartner = partnersBefore.find((item) => item.name === '当前查看伙伴')
          if (!targetPartner || !viewingPartner)
            throw new Error('failed to locate target and viewing partners')
          await getWorkbenchLocator(page, workbenchSelectors.input).fill(VIEWING_DRAFT)

          await openScheduledTasksView(page)
          await getWorkbenchLocator(page, scheduledTaskSelectors.addButton).click()
          await getWorkbenchLocator(page, scheduledTaskSelectors.formName).fill('触发验证任务')
          await setWorkbenchInput(page, TASK_PROMPT, scheduledTaskSelectors.formDescriptionInput)
          await selectScheduledTaskPartner(page, targetPartner.id)
          // Compute time immediately before save/enable so we do not miss the daily slot.
          const scheduledHhmm = upcomingDailyHhmm(120_000)
          await fillScheduledTaskTime(page, scheduledHhmm)
          await getWorkbenchLocator(page, scheduledTaskSelectors.formSave).click()
          await waitForScheduledTaskDrawerClosed(page)

          const createdTasks = await listTasks(page)
          const createdTask = createdTasks.find((task) => task.name === '触发验证任务')
          if (!createdTask) throw new Error('failed to create the scheduled task')
          if (createdTask.partnerId !== targetPartner.id) {
            throw new Error('scheduled task should bind the selected partner on save')
          }

          const enabledTask = (await listTasks(page)).find((task) => task.id === createdTask.id)
          const nextRunAt = Number(enabledTask?.nextRunAt || 0)
          const delayMs = nextRunAt - Date.now()
          if (!Number.isFinite(nextRunAt) || nextRunAt <= 0 || delayMs > 180_000) {
            throw new Error(
              `scheduled task nextRunAt is not within 3 minutes after enable: scheduledHhmm=${scheduledHhmm} nextRunAt=${nextRunAt} delayMs=${delayMs}`
            )
          }

          // 回到原查看伙伴，确认触发不抢焦点。
          await getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${viewingPartner.id}`
          ).click()

          const runningMarker = getWorkbenchLocator(
            page,
            `${workbenchSelectors.partnerItemPrefix}-${targetPartner.id}`
          ).locator('[aria-label="任务运行中"]')
          // Observe before the due time; a short run can finish between IPC polling intervals.
          await runningMarker.waitFor({ state: 'visible', timeout: 210_000 })
          const runningMarkerVisible = await runningMarker.isVisible()
          const deadline = Date.now() + 210_000
          let boundPartnerId = ''
          let triggeredMessage = false
          while (Date.now() < deadline) {
            const tasks = await listTasks(page)
            const task = tasks.find((item) => item.id === createdTask.id)
            boundPartnerId = String(task?.partnerId || '').trim()
            if (boundPartnerId) {
              const messages = await listPartnerMessages(page, boundPartnerId)
              triggeredMessage = messages.some(
                (message) => message.role === 'user' && message.content.includes(TASK_PROMPT)
              )
              if (triggeredMessage) break
            }
            await page.waitForTimeout(5_000)
          }

          let triggeredRunCompleted = false
          if (triggeredMessage && boundPartnerId) {
            const runDeadline = Date.now() + 120_000
            while (Date.now() < runDeadline) {
              const current = (await listPartners(page)).find((item) => item.id === boundPartnerId)
              if (current && !current.isRunning) {
                triggeredRunCompleted = true
                break
              }
              await page.waitForTimeout(3_000)
            }
          }

          const partnersAfterTrigger = await listPartners(page)
          const boundPartner = partnersAfterTrigger.find((item) => item.id === boundPartnerId)
          const viewingMessages = await listPartnerMessages(page, viewingPartner.id)

          const selectedStillViewing = await page.evaluate((id) => {
            const active = document.querySelector(
              `[data-testid="workbench-partner-item-${id}"].nc-sidebar-item-active`
            )
            return Boolean(active)
          }, viewingPartner.id)
          const viewingDraftUnchanged =
            (await getWorkbenchLocator(page, workbenchSelectors.input).textContent())?.trim() ===
            VIEWING_DRAFT

          return {
            runningMarkerVisible,
            scheduledHhmm,
            boundPartnerCreated: Boolean(boundPartner) && boundPartner?.id === targetPartner.id,
            sameViewingPartner: selectedStillViewing,
            viewingDraftUnchanged,
            viewingPartnerUntouched: viewingMessages.every(
              (message) => !message.content.includes(TASK_PROMPT)
            ),
            triggeredMessage,
            triggeredRunCompleted
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.runningMarkerVisible &&
              result.boundPartnerCreated &&
              result.sameViewingPartner &&
              result.viewingDraftUnchanged &&
              result.viewingPartnerUntouched &&
              result.triggeredMessage &&
              result.triggeredRunCompleted,
            {
              name: 'scheduled-task-trigger-appends-to-bound-partner',
              message:
                '定时任务到点后应向绑定伙伴追加消息并完成运行，且不切换当前查看伙伴，对齐 ST-RUN-001 / ST-RUN-002。',
              data: result
            }
          )
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
