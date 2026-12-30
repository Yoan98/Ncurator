import { expect, it } from 'vitest'
import { settingsSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { disableHostNotifications, startLocalChat } from '../../../../harness/e2e/localChat'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { getSettingsLocator, navigateToSettingsSection } from '../../../../harness/e2e/settings'
import {
  collectWorkbenchAiRunEvents,
  collectWorkbenchLlmIoRecords,
  navigateToWorkbench,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent
} from '../../../../harness/e2e/workbench'

it('computer-use-tool-availability', async () => {
  await runE2ECase({
    caseId: 'computer-use-tool-availability',
    domain: 'settings',
    suite: 'general',
    requirement: 'SET-GENERAL-011',
    description: '在真实工作台核对电脑操作开关对模型目录、加载工具和续聊的影响。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '用本机模型服务固定加载和关闭时序，验证真实模型请求的工具定义及拒绝回执。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '电脑操作开关')
      const setEnabled = async (enabled: boolean) => {
        await navigateToSettingsSection(page, 'general')
        await getSettingsLocator(page, settingsSelectors.computerUseSwitch).click()
        await expect.poll(() => page.evaluate(async () =>
          (await window.api.appSettingsGet()).allowAiComputerUse
        )).toBe(enabled)
        await navigateToWorkbench(page)
      }
      const finish = async (fromIndex: number) => {
        chat.reply('本轮已完成。')
        const completed = await waitForWorkbenchAiEvent(runtime, {
          fromIndex, name: '工作台完成本轮', matches: (event) => event.type === 'run_completed'
        })
        const records = await collectWorkbenchLlmIoRecords(runtime)
        return records.filter((record) => record.runId === completed.runId && record.caller === 'human.brain')
          .sort((left, right) => left.startedAt - right.startedAt)
      }
      const exposure = (rounds: Awaited<ReturnType<typeof finish>>, index: number) => {
        const wire = rounds[index]?.requestWire
        if (!wire) throw new Error('缺少工作台实际模型请求')
        const system = wire.messages.find(({ role }) => role === 'system')?.content ?? ''
        const loader = wire.tools.find(({ name }) => name === 'load_toolset')
        expect(loader).toBeDefined()
        const names = wire.tools.map(({ name }) => name)
        expect(system).not.toContain('image-generation')
        expect(JSON.stringify(loader?.parameters)).not.toContain('image-generation')
        expect(names).not.toContain('generate_image')
        return {
          directory: system.includes('computer-use'),
          loader: JSON.stringify(loader?.parameters).includes('computer-use'),
          bound: names.filter((name) => name.startsWith('cua_')).sort()
        }
      }
      const start = async (message: string) => {
        const fromIndex = (await collectWorkbenchAiRunEvents(runtime)).length
        await sendWorkbenchMessage(page, message)
        await expect.poll(chat.waiting).toBe(1)
        return fromIndex
      }

      const hidden = { directory: false, loader: false, bound: [] }
      const loadable = { directory: true, loader: true, bound: [] }
      expect(exposure(await finish(await start('查看当前可用的能力')), 0)).toEqual(hidden)
      await setEnabled(true)
      const loaded = await start('为这次任务准备电脑操作')
      chat.reply({ tool: 'load_toolset', args: { toolsetNames: ['computer-use'] } })
      await expect.poll(chat.waiting).toBe(1)
      const enabledRounds = await finish(loaded)
      expect(exposure(enabledRounds, 0)).toEqual(loadable)
      expect(exposure(enabledRounds, 1)).toEqual({
        ...loadable, bound: ['cua_get_api_reference', 'cua_run_code']
      })

      const inFlight = await start('接着处理上一项任务')
      await setEnabled(false)
      chat.reply({ tool: 'cua_get_api_reference', args: {} })
      const rejected = await waitForWorkbenchAiEvent(runtime, {
        fromIndex: inFlight,
        name: '执行前拦截已关闭的电脑操作',
        matches: (event) => event.type === 'tool_call_result' && event.toolName === 'cua_get_api_reference'
      })
      expect(rejected).toMatchObject({ result: { ok: false } })
      await expect.poll(chat.waiting).toBe(1)
      expect(exposure(await finish(inFlight), 1)).toEqual(hidden)
      expect(exposure(await finish(await start('关闭后继续对话')), 0)).toEqual(hidden)
      await setEnabled(true)
      return exposure(await finish(await start('重新开启后继续')), 0)
    },
    assert: async (reopened) => {
      expect(reopened).toEqual({ directory: true, loader: true, bound: [] })
    }
  })
}, 90000)
