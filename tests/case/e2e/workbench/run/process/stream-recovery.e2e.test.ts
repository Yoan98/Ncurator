import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { startLocalChat, disableHostNotifications } from '../../../../../harness/e2e/localChat'
import {
  collectWorkbenchLlmIoRecords,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent
} from '../../../../../harness/e2e/workbench'

it('stream-recovery', async () => {
  await runE2ECase({
    caseId: 'stream-recovery',
    domain: 'workbench',
    suite: 'run',
    groups: ['process'],
    requirement: 'WB-COMPOSER-014',
    description: '网络中断后新一轮遇到限流，自动重试不拼接旧草稿，模型确认截断的回答保留到下一轮。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason:
      '用本机服务中断一条流，重试时返回长度限制。生产重试、消息记录和用户继续流程均保留。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '恢复伙伴')
      await sendWorkbenchMessage(page, '汇总两条记录')
      await expect.poll(chat.waiting).toBe(1)
      const draft = '未收到确认的草稿'
      const confirmed = '第一条已确认的结果'
      const stream = chat.beginText(draft)
      await waitForWorkbenchAiEvent(runtime, {
        name: '断网前已收到增量',
        timeoutMs: 6000,
        matches: (e) => e.type === 'assistant_brain_stream_delta' && e.text.includes(draft)
      })
      stream.disconnect()
      await waitForWorkbenchAiEvent(runtime, {
        name: '半途断开后失败',
        timeoutMs: 6000,
        matches: (e) => e.type === 'run_failed'
      })
      // This socket loss is terminal. Trigger a separate retryable response on the new turn.
      chat.reply({ error: 429 })
      await sendWorkbenchMessage(page, '重新汇总')
      await page
        .getByText(/正在重试\s*1\s*\/\s*5/)
        .first()
        .waitFor({ timeout: 8000 })
      await expect.poll(chat.waiting, { timeout: 15000 }).toBe(1)
      chat.beginText(confirmed).finish('length')
      await page
        .getByText(/模型输出达到长度限制.*继续/)
        .first()
        .waitFor({ timeout: 9000 })

      expect(await page.getByText(confirmed, { exact: true }).count()).toBe(1)
      chat.reply('第二条已确认的结果')
      await sendWorkbenchMessage(page, '继续')
      await page.getByText('第二条已确认的结果', { exact: true }).first().waitFor({ timeout: 9000 })
      const records = await collectWorkbenchLlmIoRecords(runtime)
      const last = records.at(-1)
      for (const record of records) expect(record.user).not.toContain(draft)
      return { user: last?.user, confirmed }
    },
    assert: async ({ user, confirmed }) => {
      expect(user).toContain('继续')
      expect(user).toContain(confirmed)
    }
  })
}, 60000)
