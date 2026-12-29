import path from 'node:path'
import { writeFile } from 'node:fs/promises'
import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { startLocalChat, disableHostNotifications } from '../../../../../harness/e2e/localChat'
import {
  createTemporaryWorkbenchWorkspace,
  insertWorkbenchReferenceToken,
  getWorkbenchReferenceTokenTexts,
  sendWorkbenchMessageWithReferences,
  workbenchSelectors,
  collectWorkbenchLlmIoRecords,
  selectWorkbenchAttachmentThroughNativeDialog
} from '../../../../../harness/e2e/workbench'

it('reference-send-after-delete', async () => {
  await runE2ECase({
    caseId: 'reference-send-after-delete',
    domain: 'workbench',
    suite: 'conversation',
    groups: ['scope'],
    // 验证默认地址和显式引用同时传入请求，不代替实际检索排序与模型取舍。
    requirement: 'WB-CORE-002',
    description: '键盘删除第二个引用后，已发送消息和模型请求只保留第一个引用，附件只附名称和路径。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason:
      '本机模型提供固定回执，沿用文件对话框的路径选择夹具，引用输入和请求投影走桌面真实流程。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('reference-send-after-delete')
      const chat = await startLocalChat(runtime, '资料范围伙伴', rootPath)
      const kept = 'human-input.txt'
      const removed = 'sample-edit.docx'
      const attachments = ['second.txt', 'first.txt'].map((name) => path.join(rootPath, name))
      const secret = '仅在附件正文出现的段落'
      for (const file of attachments) {
        await writeFile(file, secret)
        await selectWorkbenchAttachmentThroughNativeDialog(page, file)
      }
      await insertWorkbenchReferenceToken(page, kept)
      await insertWorkbenchReferenceToken(page, removed)
      const tokens = () => getWorkbenchReferenceTokenTexts(page)
      expect(await tokens()).toEqual([
        expect.stringContaining(kept),
        expect.stringContaining(removed)
      ])
      for (let i = 0; i < 3 && (await tokens()).length === 2; i++)
        await page.keyboard.press('Backspace')
      await expect.poll(tokens).toEqual([expect.stringContaining(kept)])
      chat.reply('确认资料范围')
      await sendWorkbenchMessageWithReferences(page, '核对资料')
      await page.getByText('确认资料范围', { exact: true }).first().waitFor({ timeout: 10000 })
      const bubble = await page
        .getByTestId(workbenchSelectors.userMessageReferences)
        .first()
        .textContent()
      expect(bubble).toContain(kept)
      expect(bubble).not.toContain(removed)
      const records = await collectWorkbenchLlmIoRecords(runtime)
      // Decode the recorded messages before comparing native Windows paths.
      const input = records
        .flatMap((record) => JSON.parse(record.user) as { content: string }[])
        .map((message) => message.content)
        .join('\n')
      const workspace = input.match(/<默认用户工作区>([\s\S]*?)<\/默认用户工作区>/u)?.[1]
      const selected = input.match(/<用户@的资源>([\s\S]*?)<\/用户@的资源>/u)?.[1]
      expect(workspace).toContain(rootPath)
      expect(selected).toContain(path.join(rootPath, kept))
      expect(selected).not.toContain(removed)
      expect(input).not.toContain(secret)
      expect(input.indexOf(attachments[0])).toBeGreaterThanOrEqual(0)
      expect(input.indexOf(attachments[1])).toBeGreaterThan(input.indexOf(attachments[0]))
      return input
    },
    assert: async (input) => {
      expect(input).toContain('human-input.txt')
      expect(input).not.toContain('sample-edit.docx')
    }
  })
}, 45000)
