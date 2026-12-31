import { expect, it } from 'vitest'
import { settingsSelectors } from '../../../../../src/renderer/src/testing/selectors'
import { disableHostNotifications, startLocalChat } from '../../../../harness/e2e/localChat'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { getSettingsLocator, navigateToSettingsSection } from '../../../../harness/e2e/settings'
import {
  collectWorkbenchAiRunEvents,
  navigateToWorkbench,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'ai-task-step-limit'
const LIMIT_MESSAGE = '已达到运行上限，可继续对话推进'
const LOAD_TOOLSET = { tool: 'load_toolset', args: { toolsetNames: ['terminal'] } }

it(CASE_ID, async () => {
  await runE2ECase({
    caseId: CASE_ID,
    domain: 'settings',
    suite: 'general',
    requirement: 'SET-GENERAL-012',
    description: '核对运行步数限制默认关闭、下次运行生效，以及重启后继续使用已保存的选择。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '本机模型固定返回一次工具调用，用缩短的上限验证真实任务的结束行为。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    extraEnv: { NCURATOR_E2E_HUMAN_GRAPH_RECURSION_LIMIT_ONCE: '2' },
    runMode: 'single',
    execute: async (runtime) => {
      const chat = await startLocalChat(runtime, '步数限制伙伴')
      const openLimitSetting = async () => {
        const { page } = runtime
        await navigateToSettingsSection(page, 'general')
        const limit = getSettingsLocator(page, settingsSelectors.limitAiTaskStepsSwitch)
        await expect.poll(() => limit.isEnabled()).toBe(true)
        return limit
      }
      const send = async (message: string) => {
        await navigateToWorkbench(runtime.page)
        const fromIndex = (await collectWorkbenchAiRunEvents(runtime)).length
        await sendWorkbenchMessage(runtime.page, message)
        await expect.poll(chat.waiting, { timeout: 10_000 }).toBe(1)
        return fromIndex
      }
      const finish = async (fromIndex: number, answer: string) => {
        chat.reply(LOAD_TOOLSET)
        chat.reply(answer)
        await waitForWorkbenchAiEvent(runtime, {
          fromIndex,
          name: '没有步数上限的运行完成',
          timeoutMs: 15_000,
          matches: (event) => event.type === 'run_completed'
        })
        await runtime.page.getByText(answer, { exact: true }).waitFor({ state: 'visible' })
      }

      const initial = await openLimitSetting()
      expect(await initial.getAttribute('aria-label')).toBe('AI运行最大上限')
      await runtime.page.getByText('AI运行最大上限', { exact: true }).waitFor({ state: 'visible' })
      await runtime.page
        .getByText('开启后，AI运行达到一定数量时会自动停止', { exact: true })
        .waitFor({ state: 'visible' })
      expect(await initial.isChecked()).toBe(false)
      const active = await send('开始第一项任务')
      const enable = await openLimitSetting()
      await enable.click()
      await expect.poll(() => enable.isChecked()).toBe(true)
      await navigateToWorkbench(runtime.page)
      await finish(active, '第一项任务已完成。')

      await runtime.restartApp()
      const restored = await openLimitSetting()
      expect(await restored.isChecked()).toBe(true)
      const limited = await send('开始第二项任务')
      chat.reply(LOAD_TOOLSET)
      const failure = await waitForWorkbenchAiEvent(runtime, {
        fromIndex: limited,
        name: '达到步数限制',
        timeoutMs: 15_000,
        matches: (event) => event.type === 'run_failed'
      })
      await runtime.page.getByText(LIMIT_MESSAGE, { exact: true }).first().waitFor({
        state: 'visible'
      })

      const disable = await openLimitSetting()
      await disable.click()
      await expect.poll(() => disable.isChecked()).toBe(false)
      await finish(await send('开始第三项任务'), '第三项任务已完成。')
      return failure
    },
    assert: async (failure, runtime) => {
      await runtime.assertThat(
        failure.type === 'run_failed' &&
          failure.code === 'runtime_limit' &&
          failure.message === LIMIT_MESSAGE,
        {
          name: 'ai-task-step-limit-stops-a-run',
          message: '开启步数限制后，任务达到上限时停止并提示可以继续对话。'
        }
      )
    }
  })
}, 120_000)
