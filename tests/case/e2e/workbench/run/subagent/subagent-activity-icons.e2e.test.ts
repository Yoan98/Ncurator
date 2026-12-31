import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import { sendWorkbenchMessage, workbenchSelectors } from '../../../../../harness/e2e/workbench'

it('subagent-activity-icons', async () => {
  await runE2ECase({
    caseId: 'subagent-activity-icons',
    domain: 'workbench',
    suite: 'run',
    groups: ['subagent'],
    requirement: 'WB-SUBAGENT-001',
    description: '派发、查看和回传使用同一子伙伴形象，只有最新过程标题播放动作。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '控制主子请求的返回顺序，在真实子任务执行和投递时检查每个动效。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '协作伙伴')
      const main = page.getByTestId(workbenchSelectors.messageList)
      const icon = (name: string) =>
        main.locator('summary .nc-roll-current [data-process-icon-kind="' + name + '"]').last()
      const moving = (name: string) =>
        icon(name).evaluate((el) => el.getAnimations({ subtree: true }).length > 0)
      const profile = (name: string) =>
        icon(name)
          .locator('.nc-partner-avatar-orbit')
          .evaluate((orbit) => {
            const body = orbit.previousElementSibling!
            return [body.getAttribute('d'), body.getAttribute('fill')]
          })
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      chat.reply({ tool: 'load_toolset', args: { toolsetNames: ['subagent'] } })
      chat.reply({
        tool: 'delegate_to_subagent',
        args: { agents: [{ name: '核对员', instruction: '核对编号' }] }
      })
      await sendWorkbenchMessage(page, '请小伙伴核对编号')
      await expect.poll(chat.waiting, { timeout: 15000 }).toBe(2)
      await icon('dispatch').waitFor({ state: 'visible' })
      await expect.poll(() => moving('dispatch')).toBe(true)
      const appearance = await profile('dispatch')
      await icon('dispatch').click()
      const runner = main.getByTestId('subagent-task').locator('.nc-partner-avatar-hop')
      await runner.waitFor({ state: 'visible' })
      expect(await runner.evaluate((el) => getComputedStyle(el).animationName)).toBe(
        'nc-partner-side-hop'
      )
      chat.replyWithTool('list_agent', {})
      await expect.poll(chat.waiting).toBe(2)
      await icon('checkProgress').waitFor({ state: 'visible' })
      await expect.poll(() => moving('dispatch')).toBe(false)
      expect(await moving('checkProgress')).toBe(true)
      expect(await profile('checkProgress')).toEqual(appearance)
      const parent = icon('checkProgress').locator('.nc-subagent-parent svg > path').first()
      const sidebar = page
        .getByTestId(workbenchSelectors.partnersList)
        .locator('.nc-partner-avatar-hop svg > path')
        .first()
      expect(await parent.getAttribute('d')).toBe(await sidebar.getAttribute('d'))
      expect(await parent.getAttribute('fill')).toBe(await sidebar.getAttribute('fill'))
      await page.emulateMedia({ reducedMotion: 'reduce' })
      await expect.poll(() => moving('checkProgress')).toBe(false)
      await page.emulateMedia({ reducedMotion: 'no-preference' })
      // The child is now the earlier pending request.
      chat.reply('核对完成')
      await icon('success').waitFor({ state: 'visible', timeout: 12000 })
      await expect.poll(() => moving('success')).toBe(true)
      expect(await moving('checkProgress')).toBe(false)
      expect(await profile('success')).toEqual(appearance)
      // The receipt arrived while the parent was already waiting for a response.
      chat.reply('已收到')
      await expect.poll(chat.waiting, { timeout: 10000 }).toBe(1)
      chat.reply('编号已核对')
      await main
        .getByText('编号已核对', { exact: true })
        .waitFor({ state: 'visible', timeout: 12000 })
      const toggle = main
        .locator(`[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`)
        .first()
      await expect.poll(() => toggle.getAttribute('aria-expanded')).toBe('false')
      await page.reload()
      await toggle.click()
      expect(await profile('checkProgress')).toEqual(appearance)
      expect(await profile('success')).toEqual(appearance)
      expect(await moving('success')).toBe(false)
      await toggle.click()
      chat.reply({ tool: 'load_toolset', args: { toolsetNames: ['subagent'] } })
      chat.reply({
        tool: 'delegate_to_subagent',
        args: { agents: [{ name: '复核员', instruction: '复核编号' }] }
      })
      await sendWorkbenchMessage(page, '请另一位小伙伴复核')
      await expect.poll(chat.waiting, { timeout: 12000 }).toBe(2)
      const reviewer = await profile('dispatch')
      chat.replyWithTool('list_agent', {})
      await expect.poll(chat.waiting).toBe(2)
      chat.reply({ error: 401 })
      await icon('failure').waitFor({ state: 'visible', timeout: 12000 })
      expect(await moving('failure')).toBe(true)
      expect(await profile('failure')).toEqual(reviewer)
      chat.reply('收到复核反馈')
      await expect.poll(chat.waiting, { timeout: 10000 }).toBe(1)
      chat.reply('复核未完成')
      await main.getByText('复核未完成', { exact: true }).waitFor({ state: 'visible' })
      const last = main
        .locator(`[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`)
        .last()
      await expect.poll(() => last.getAttribute('aria-expanded')).toBe('false')
      await last.click()
      return moving('failure')
    },
    assert: async (animated) => {
      expect(animated).toBe(false)
    }
  })
}, 60000)
