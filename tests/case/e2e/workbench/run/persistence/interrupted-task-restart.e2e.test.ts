import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import {
  collectWorkbenchLlmIoRecords,
  navigateToWorkbench,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('interrupted-task-restart', async () => {
  await runE2ECase({
    caseId: 'interrupted-task-restart',
    requirement: 'WB-SESSION-007',
    domain: 'workbench',
    suite: 'run',
    groups: ['persistence'],
    description: '运行中进程退出，重新打开只显示中断，用户续做时保留原始任务。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '本机模型挂起请求以固定崩溃时点，验证真实重启与上下文恢复，不评价模型能力。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const chat = await startLocalChat(runtime, '恢复记录')
      const task = '汇总周一的会议记录'
      await sendWorkbenchMessage(runtime.page, task)
      await expect.poll(chat.waiting).toBe(1)
      const { page } = await runtime.restartApp({ crash: true })
      await navigateToWorkbench(page)
      const failure = page.getByTestId(
        new RegExp('^' + workbenchSelectors.assistantRunFailurePrefix)
      )
      await failure.waitFor({ state: 'visible', timeout: 10000 })
      expect(await failure.innerText()).toContain('中断')
      expect(chat.waiting()).toBe(0)
      const next = '继续整理并列出待办'
      await sendWorkbenchMessage(page, next)
      await expect.poll(chat.waiting).toBe(1)
      chat.reply('已整理完毕')
      await page.getByText('已整理完毕', { exact: true }).first().waitFor({ timeout: 10000 })
      const records = await collectWorkbenchLlmIoRecords(runtime)
      return { task, next, user: records.at(-1)?.user }
    },
    assert: async ({ task, next, user }) => {
      expect(user).toContain(task)
      expect(user?.split(next)).toHaveLength(2)
    }
  })
}, 90000)
