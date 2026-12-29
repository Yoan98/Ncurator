import { expect, it } from 'vitest'
import { dismissNativeConfirmation, openNativeConfirmation } from '../../../../../harness/e2e/nativeConfirm'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, runLocalTerminalTask } from '../../../../../harness/e2e/localChat'
import {
  collectWorkbenchAiRunEvents,
  createTemporaryWorkbenchWorkspace,
  waitForWorkbenchAiEvent,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('terminal-session-recovery', async () => {
  await runE2ECase({
    caseId: 'terminal-session-recovery',
    domain: 'workbench',
    suite: 'run',
    groups: ['process'],
    // 已结束的终端不计入清空拦截，未覆盖后台小伙伴、混合任务或并发清理。
    requirement: 'WB-TERMINAL-001',
    description: '同轮占满终端后按清单中断指定任务，确认新命令可执行且未结束的终端阻止清空。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason: '本机模型只给出定时等待、中断和回显指令。桌面实际执行并回收临时终端。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { rootPath } = await createTemporaryWorkbenchWorkspace('terminal-session-recovery')
      const hold = (i: number) =>
        (process.platform === 'win32' ? 'Start-Sleep -Seconds ' : 'sleep ') + (75 + i)
      const { chat, result, runCommand } = await runLocalTerminalTask(runtime, rootPath, {
        message: '检查终端并发，回收指定任务后重试',
        command: hold(0),
        maxWaitSeconds: 0
      })
      const sessions: { terminalId: string; command: string; status: string }[] = []
      for (let i = 0; i < 5; i++) {
        const current = i === 0 ? result : await runCommand(hold(i), 0)
        expect(current).toMatchObject({ ok: true, data: { status: 'running' } })
        const id = (current.data as { terminalId?: string }).terminalId
        if (!id) throw Error('缺少终端编号')
        sessions.push({ terminalId: id, command: hold(i), status: 'running' })
      }
      expect(new Set(sessions.map((s) => s.terminalId)).size).toBe(sessions.length)
      const echo = 'echo terminal-recovered'
      const blocked = await runCommand(echo, 4)
      expect(blocked).toMatchObject({
        ok: false,
        data: {
          error: 'terminal_session_limit_reached',
          scope: 'run',
          limit: sessions.length,
          sessions: expect.arrayContaining(
            sessions.map((session) => expect.objectContaining(session))
          )
        }
      })
      expect((blocked.data as { sessions: unknown[] }).sessions).toHaveLength(sessions.length)
      const fromIndex = (await collectWorkbenchAiRunEvents(runtime)).length
      const target = sessions[2].terminalId
      chat.reply({
        tool: 'terminal_write_stdin',
        args: { terminalId: target, action: 'interrupt' }
      })
      const stopped = await waitForWorkbenchAiEvent(runtime, {
        name: '指定终端已中断',
        fromIndex,
        timeoutMs: 10000,
        matches: (e) => e.type === 'tool_call_result' && e.toolName === 'terminal_write_stdin'
      })
      expect(stopped).toMatchObject({
        result: { ok: true, data: { terminalId: target, status: 'cancelled' } }
      })
      const retried = await runCommand(echo, 4)
      chat.reply('回收完毕')
      await runtime.page.getByText('回收完毕', { exact: true }).first().waitFor({ timeout: 8000 })
      const starts = (await collectWorkbenchAiRunEvents(runtime)).filter(
        (e) => e.type === 'run_started'
      )
      expect(starts).toHaveLength(1)
      const { page } = runtime
      const partnerId = starts[0].partnerId
      const history = () =>
        page.evaluate(async (partnerId) => {
          const { messages } = await window.api.partnerOpen({ partnerId })
          return messages.map((message) => message.id)
        }, partnerId)
      const clear = page.getByTestId(workbenchSelectors.clearContextButton)
      await clear.waitFor({ state: 'visible', timeout: 8000 })
      const before = await history()
      expect(before.length).toBeGreaterThan(0)
      const dialog = await openNativeConfirmation(runtime, clear, '清空消息记录？')
      const checkbox = dialog.getByRole('checkbox', { name: '同时删除文件修改历史', exact: true })
      await checkbox.check()
      const confirm = dialog.getByRole('button', { name: '清空', exact: true })
      await confirm.click()
      const blockedMessage = '该伙伴还有 4 个终端正在运行，请先关闭终端后再清空消息记录。'
      await dialog.getByText(blockedMessage, { exact: true }).waitFor({ timeout: 5000 })
      expect(await checkbox.isChecked()).toBe(true)
      expect(await confirm.isEnabled()).toBe(true)
      expect(await history()).toEqual(before)
      await dismissNativeConfirmation(dialog, 'cancel', '清空')
      expect(await history()).toEqual(before)
      return retried
    },
    assert: async (retried) => {
      expect(retried).toMatchObject({
        ok: true,
        data: {
          status: 'succeeded',
          exitCode: 0,
          output: expect.stringContaining('terminal-recovered')
        }
      })
    }
  })
}, 85000)
