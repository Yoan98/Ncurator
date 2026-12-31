import path from 'node:path'
import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import {
  createTemporaryWorkbenchWorkspace,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('activity-tool-icons', async () => {
  await runE2ECase({
    caseId: 'activity-tool-icons',
    domain: 'workbench',
    suite: 'run',
    groups: ['process'],
    requirement: 'WB-COMPOSER-009',
    description: '同组写入、编辑保持最新工具动画，换组后展示独立的组图标和静态明细。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason: '控制相邻工具返回和下一次调用的间隔，真实写入临时工作区并观察标题变化。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('activity-tool-icons')
      const chat = await startLocalChat(runtime, '文件伙伴', rootPath)
      const sourcePath = path.join(rootPath, 'note.md')
      const main = page.getByTestId(workbenchSelectors.messageList)
      const file = main.locator('details[data-activity-group="text-file"]')
      const heading = file.locator('summary .nc-roll-current .nc-activity-icon')
      chat.reply({ tool: 'file_write', args: { sourcePath, mode: 'create', content: '初稿' } })
      await sendWorkbenchMessage(page, '整理笔记')
      await expect.poll(chat.waiting, { timeout: 12000 }).toBe(1)
      await heading.waitFor({ state: 'visible' })
      expect(await heading.getAttribute('data-process-icon-kind')).toBe('filePlus')
      expect(await heading.getAttribute('data-active')).toBe('true')
      chat.reply({
        tool: 'file_edit',
        args: { sourcePath, edits: [{ oldText: '初稿', newText: '定稿' }] }
      })
      await expect.poll(chat.waiting).toBe(1)
      await expect.poll(() => heading.getAttribute('data-process-icon-kind')).toBe('filePen')
      expect(await heading.getAttribute('data-active')).toBe('true')
      await file.locator('summary').click()
      const details = file.locator('.nc-activity-rows .nc-activity-icon')
      expect(
        await details.evaluateAll((icons) =>
          icons.map((icon) => icon.getAttribute('data-process-icon-kind'))
        )
      ).toEqual(['filePlus', 'filePen'])
      expect(
        await details.evaluateAll((icons) => icons.some((icon) => icon.hasAttribute('data-active')))
      ).toBe(false)
      chat.reply({
        tool: 'load_toolset',
        args: { toolsetNames: ['skill-management', 'scheduled-tasks'] }
      })
      await expect.poll(() => heading.getAttribute('data-process-icon-kind')).toBe('files')
      expect(await heading.getAttribute('data-active')).toBeNull()
      chat.reply({ tool: 'skill_list', args: {} })
      const skill = main.locator(
        '[data-activity-group="skill-management"] summary .nc-activity-icon'
      )
      await expect.poll(() => skill.getAttribute('data-process-icon-kind')).toBe('skillList')
      chat.reply({ tool: 'scheduled_task_list', args: {} })
      await expect.poll(() => skill.getAttribute('data-process-icon-kind')).toBe('puzzle')
      const calendar = main.locator(
        '[data-activity-group="scheduled-tasks"] summary .nc-activity-icon'
      )
      await expect.poll(() => calendar.getAttribute('data-process-icon-kind')).toBe('calendarDays')
      chat.reply('整理完毕')
      await main.getByText('整理完毕', { exact: true }).waitFor({ state: 'visible' })
      await main
        .locator(`[data-testid^="${workbenchSelectors.assistantProcessTogglePrefix}-"]`)
        .click()
      return calendar.getAttribute('data-process-icon-kind')
    },
    assert: async (kind) => {
      expect(kind).toBe('calendarClock')
    }
  })
}, 60000)
