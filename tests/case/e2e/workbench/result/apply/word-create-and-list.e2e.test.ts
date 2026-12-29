import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import JSZip from 'jszip'
import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { runLocalTerminalTask, disableHostNotifications } from '../../../../../harness/e2e/localChat'
import {
  createTemporaryWorkbenchWorkspace,
  getWorkbenchPrefixLocator,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('word-create-and-list', async () => {
  await runE2ECase({
    caseId: 'word-create-and-list',
    domain: 'workbench',
    suite: 'result',
    groups: ['apply'],
    requirement: 'WB-APPLY-002',
    description: '新建 Word 后，回复完成前读回磁盘正文，并检查本轮唯一修改入口。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason:
      '本机模型选择固定写作脚本，命令审核请求返回不可用，通过界面人工确认。真实调用内置 Word 引擎，在临时目录创建新文件。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('word-create-and-list')
      await writeFile(
        path.join(rootPath, 'create.mjs'),
        `
       import {Document} from '@ncurator/word'
       const doc=Document.create()
       doc.addParagraph('工作记录初稿')
       await doc.saveAs('note.docx')
     `
      )
      const { chat, result } = await runLocalTerminalTask(runtime, rootPath, {
        message: '新建工作记录',
        command: 'ncurator-word run create.mjs',
        maxWaitSeconds: 60
      })
      expect(result).toMatchObject({ ok: true, data: { exitCode: 0 } })
      const zip = await JSZip.loadAsync(await readFile(path.join(rootPath, 'note.docx')))
      expect(await zip.file('word/document.xml')?.async('string')).toContain('工作记录初稿')
      chat.reply('工作记录已保存')
      await page.getByText('工作记录已保存', { exact: true }).first().waitFor({ timeout: 10000 })
      const entries = getWorkbenchPrefixLocator(
        page,
        workbenchSelectors.assistantTurnApplyPrefix
      ).filter({ hasText: 'note.docx' })
      await entries.first().waitFor({ timeout: 10000 })
      return await entries.count()
    },
    assert: async (count) => {
      expect(count).toBe(1)
    }
  })
}, 100000)
