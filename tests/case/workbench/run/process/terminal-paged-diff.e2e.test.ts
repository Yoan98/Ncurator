import { execFile } from 'node:child_process'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { it, expect } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import { runLocalTerminalTask, disableHostNotifications } from '../../../../harness/e2e/localChat'
import { createTemporaryWorkbenchWorkspace } from '../../../../harness/e2e/workbench'

it('terminal-paged-diff', async () => {
  await runE2ECase({
    caseId: 'terminal-paged-diff',
    domain: 'workbench',
    suite: 'run',
    groups: ['process'],
    // Completed command exit status only. Waiting, yielding and session limits have separate checks.
    acceptance: ['WB-TERMINAL-001-AC9', 'WB-TERMINAL-001-AC8'],
    description: '终端在临时仓库执行多屏 git diff，无需按键就返回完整内容和退出码。',
    fixtures: ['tests/fixtures/workspace'],
    serviceMode: 'fixture',
    fixtureReason: '本机模型给出单条只读 diff 指令，桌面实际启动 Git 并读取结果。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const { rootPath } = await createTemporaryWorkbenchWorkspace('terminal-paged-diff')
      const git = promisify(execFile)
      const file = path.join(rootPath, 'report.txt')
      await git('git', ['init', '-q'], { cwd: rootPath })
      await writeFile(file, 'original\n')
      await git('git', ['add', '--', 'report.txt'], { cwd: rootPath })
      await writeFile(file, Array.from({ length: 180 }, (_, i) => 'line-' + i + '\n').join(''))
      const { chat, result } = await runLocalTerminalTask(runtime, rootPath, {
        message: '对比本次修改',
        command: 'git diff -- report.txt',
        maxWaitSeconds: 5
      })
      chat.reply('对比完成')
      await page.getByText('对比完成', { exact: true }).first().waitFor({ timeout: 8000 })
      return result
    },
    assert: async (result) => {
      expect(result).toMatchObject({
        ok: true,
        data: {
          status: 'succeeded',
          exitCode: 0,
          hasMoreOutput: false,
          output: expect.stringMatching(/-original[\s\S]*\+line-0[\s\S]*\+line-179/)
        }
      })
    }
  })
}, 55000)
