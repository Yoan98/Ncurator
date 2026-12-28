import { it, expect } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { startLocalChat, disableHostNotifications } from '../../../../harness/e2e/localChat'
import {
  createTemporaryWorkbenchWorkspace,
  getWorkbenchPrefixLocator,
  sendWorkbenchMessage,
  workbenchSelectors,
  collectWorkbenchAiRunEvents,
  waitForWorkbenchApplyRecordStatus
} from '../../../../harness/e2e/workbench'

it('text-edit-batches', async () => {
  await runE2ECase({
    caseId: 'text-edit-batches',
    domain: 'workbench',
    suite: 'result',
    groups: ['apply'],
    // Non-unique match, independent CRLF reversions and selection. Partner deletion and post-save failures are separate.
    acceptance: ['WB-APPLY-003-AC16', 'WB-APPLY-003-AC3', 'WB-APPLY-002-AC4', 'WB-PANEL-003-AC10'],
    description: '不唯一匹配不能写入，两轮文本修改后逐批回退并逐字节检查。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason: '本机服务依次返回编辑请求。真实桌面执行工具、写入和回退临时文件。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('text-edit-batches')
      const file = path.join(rootPath, 'batch-note.txt')
      const bytes = (name: string) => Buffer.from('标记\r\n负责人：' + name + '\r\n标记\r\n')
      await fs.writeFile(file, bytes('甲'))
      const chat = await startLocalChat(runtime, '修订伙伴', rootPath)
      const edit = async (oldText: string, newText: string, label: string) => {
        chat.reply({ tool: 'file_edit', args: { sourcePath: file, edits: [{ oldText, newText }] } })
        chat.reply(label + '完毕')
        await sendWorkbenchMessage(page, label)
        await page
          .getByText(label + '完毕', { exact: true })
          .first()
          .waitFor({ timeout: 12000 })
        const event = (await collectWorkbenchAiRunEvents(runtime))
          .filter((event) => event.type === 'tool_call_result' && event.toolName === 'file_edit')
          .at(-1)
        if (event?.type !== 'tool_call_result' || !event.result) throw Error('未取得编辑结果')
        return event.result
      }
      const rejected = await edit('标记', '重复', '检查重复行')
      expect(rejected).toMatchObject({
        ok: false,
        data: { error: expect.stringContaining('匹配了 2 处') }
      })
      expect(await fs.readFile(file)).toEqual(bytes('甲'))
      const entries = getWorkbenchPrefixLocator(
        page,
        workbenchSelectors.assistantTurnApplyPrefix
      ).filter({ hasText: 'batch-note.txt' })
      for (const [from, to] of [
        ['甲', '乙'],
        ['乙', '丙']
      ]) {
        const change = await edit(from, to, '负责人改为' + to)
        expect(change.ok).toBe(true)
        expect(await fs.readFile(file)).toEqual(bytes(to))
      }
      await expect.poll(() => entries.count()).toBe(2)
      await entries.last().click()
      await page.getByTestId(workbenchSelectors.workspaceExplorerToggle).click({ timeout: 5000 })
      await page.getByTestId(workbenchSelectors.workspaceExplorerOverlay).waitFor({ timeout: 4000 })
      const changes = getWorkbenchPrefixLocator(page, workbenchSelectors.workspaceFileChangePrefix)
      await changes.first().waitFor({ timeout: 4000 })
      const latest = (await entries.last().getAttribute('data-testid'))?.slice(
        workbenchSelectors.assistantTurnApplyPrefix.length + 1
      )
      expect(await changes.count()).toBe(1)
      expect(await changes.first().getAttribute('data-testid')).toBe(
        workbenchSelectors.workspaceFileChangePrefix + '-' + latest
      )
      const modes = page.getByTestId(workbenchSelectors.workspaceExplorerModeSwitch)
      const all = modes.getByRole('button', { name: '全部', exact: true })
      const thisRun = modes.getByRole('button', { name: /本次运行改动/ })
      const color = async () =>
        modes
          .getByRole('button')
          .evaluateAll((buttons) => buttons.map((b) => getComputedStyle(b).backgroundColor))
      const active = await color()
      expect(active[1]).not.toBe(active[0])
      await all.click()
      await expect.poll(color).toEqual([...active].reverse())
      await thisRun.click()
      await changes.first().click({ timeout: 4000 })
      await expect.poll(color).toEqual(active)
      await expect
        .poll(() => changes.first().getAttribute('aria-current', { timeout: 2000 }))
        .toBe('true')
      await thisRun.click()
      await expect
        .poll(() => changes.first().getAttribute('aria-current', { timeout: 2000 }))
        .toBeNull()
      expect(await page.getByTestId(workbenchSelectors.applyPanel).isVisible()).toBe(true)
      await page.keyboard.press('Escape')
      for (const [index, restored] of [
        [1, '乙'],
        [0, '甲']
      ] as const) {
        await entries.nth(index).click()
        await page.getByTestId(workbenchSelectors.applyRevertButton).click({ timeout: 5000 })
        await page.getByTestId(workbenchSelectors.applyRevertConfirmButton).click({ timeout: 5000 })
        await expect.poll(() => fs.readFile(file)).toEqual(bytes(restored))
        await waitForWorkbenchApplyRecordStatus(page, 'reverted')
        await expect.poll(() => entries.nth(index).innerText()).toContain('已回退')
      }
      return await entries.count()
    },
    assert: async (count) => {
      expect(count).toBe(2)
    }
  })
}, 60000)
