import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import { sendWorkbenchMessage, workbenchSelectors } from '../../../../../harness/e2e/workbench'

it('interrupted-task-sleep', async () => {
  await runE2ECase({
    caseId: 'interrupted-task-sleep',
    requirement: 'WB-SESSION-007',
    domain: 'workbench',
    suite: 'run',
    groups: ['persistence'],
    description: '模型等待期间休眠，唤醒后显示中断及休眠时长，用户可继续。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '本机模型保持连接，仅在被测应用中模拟系统电源事件，不验证物理休眠或真实模型。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '休眠恢复')
      await sendWorkbenchMessage(page, '整理会议记录')
      await expect.poll(chat.waiting).toBe(1)
      await runtime.electronApp.evaluate(async ({ powerMonitor }) => {
        powerMonitor.emit('suspend')
        await new Promise((resolve) => setTimeout(resolve, 5500))
        powerMonitor.emit('resume')
      })
      const byPrefix = (prefix: string) => page.getByTestId(new RegExp('^' + prefix))
      const failure = byPrefix(workbenchSelectors.assistantRunFailurePrefix)
      await failure.waitFor({ state: 'visible', timeout: 10000 })
      const title = await failure.innerText()
      await byPrefix(workbenchSelectors.assistantRunFailureDetailTogglePrefix).click()
      const detail = await byPrefix(workbenchSelectors.assistantRunFailureDetailPrefix).innerText()
      await expect.poll(chat.waiting).toBe(0)
      chat.reply('已继续整理')
      await sendWorkbenchMessage(page, '继续')
      await page.getByText('已继续整理', { exact: true }).first().waitFor({ timeout: 10000 })
      return { title, detail }
    },
    assert: async ({ title, detail }) => {
      expect(title).toContain('任务已中断，可继续对话推进')
      expect(detail).toMatch(/电脑休眠\s*\d+\s*秒/)
      expect(title + detail).not.toContain('模型响应超时')
    }
  })
}, 60000)
