import { setTimeout as wait } from 'node:timers/promises'
import { expect, it } from 'vitest'
import { createDailyTaskThroughUi } from '../../../../harness/e2e/scheduledTask'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../harness/e2e/localChat'
import { openScheduledTasksView, scheduledTaskSelectors } from '../../../../harness/e2e/workbench'

const minute = 60_000
const tomorrow = (time: number) => {
  const date = new Date(time)
  return date.setDate(date.getDate() + 1)
}

it('scheduled-task-offline-boundaries', async () => {
  await runE2ECase({
    caseId: 'scheduled-task-offline-boundaries',
    domain: 'workbench',
    suite: 'scheduled-task',
    requirement: 'ST-RUN-003',
    description: '跨过一个实际触发点后重启，下一分钟对照同一伙伴启用和停用的任务。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason:
      '本机服务仅应答模型请求。通过界面设置真实任务，应用退出期间只等待，不修改时钟和存储。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '定时验证伙伴')
      const partner = (await page.evaluate(() => window.api.partnerList())).find(
        (item) => item.name === '定时验证伙伴'
      )
      if (!partner) throw new Error('未创建定时验证伙伴')
      const tasks = () => runtime.page.evaluate(() => window.api.scheduledTaskList())
      const messages = () =>
        runtime.page.evaluate(async (partnerId) => {
          const { messages } = await window.api.partnerOpen({ partnerId, limit: 50 })
          return messages
            .filter((message) => message.role === 'user')
            .map((message) => message.content)
        }, partner.id)
      await openScheduledTasksView(page)
      const missed = Math.ceil((Date.now() + 35_000) / minute) * minute
      const due = missed + minute
      const create = async (name: string, time: number) => {
        const hhmm = new Date(time).toTimeString().slice(0, 5)
        await createDailyTaskThroughUi(page, {
          name,
          description: name,
          partnerId: partner.id,
          hhmm
        })
        const task = (await tasks()).find((entry) => entry.name === name)
        if (!task) throw new Error('找不到已保存的任务 ' + name)
        expect(task).toMatchObject({ partnerId: partner.id, enabled: true, nextRunAt: time })
        return task
      }
      const offline = await create('关闭期间错过', missed)
      const disabled = await create('到点前已关闭', due)
      const active = await create('正常到点', due)
      await page.getByTestId(scheduledTaskSelectors.itemTogglePrefix + '-' + disabled.id).click()
      const read = async (id: string) => (await tasks()).find((entry) => entry.id === id)
      const stopped = { enabled: false, nextRunAt: null, busyCancelNoticeAt: null }
      await expect.poll(() => read(disabled.id)).toMatchObject(stopped)
      await runtime.restartApp({
        prepareUserData: async () => {
          // The previous process has exited. Do not start a new one until after the first due time.
          const remaining = missed - Date.now()
          expect(remaining).toBeGreaterThan(0)
          await wait(remaining + 250)
        }
      })
      await expect
        .poll(() => read(offline.id), { timeout: 10_000 })
        .toMatchObject({
          enabled: true,
          nextRunAt: tomorrow(missed),
          busyCancelNoticeAt: null
        })
      expect(await messages()).toEqual([])
      expect(await read(disabled.id)).toMatchObject(stopped)
      expect(await read(active.id)).toMatchObject({ enabled: true, nextRunAt: due })
      expect(Date.now()).toBeLessThan(due)
      chat.reply('已收到')
      await expect
        .poll(() => read(active.id), { timeout: due - Date.now() + 15_000, interval: 500 })
        .toMatchObject({ nextRunAt: tomorrow(due), busyCancelNoticeAt: null })
      expect(Date.now()).toBeGreaterThanOrEqual(due)
      expect(await read(disabled.id)).toMatchObject(stopped)
      return { messages: await messages(), expected: active.description }
    },
    assert: async (result, runtime) => {
      await runtime.assertThat(
        result.messages.length === 1 && result.messages[0].includes(result.expected),
        {
          name: 'only-enabled-task-ran-once',
          message: '跨过触发时刻后重启不补跑，下一时刻只有启用任务发出一条消息。',
          data: result
        }
      )
    }
  })
}, 210_000)
