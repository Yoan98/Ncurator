import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import {
  collectWorkbenchLlmIoRecords,
  createPartnerThroughWorkbenchUi,
  dismissWorkbenchPartnerDeleteConfirmation,
  openWorkbenchPartnerDeleteConfirmation,
  selectWorkbenchAiPreference,
  selectWorkbenchModel,
  sendWorkbenchMessage,
  workbenchSelectors
} from '../../../../../harness/e2e/workbench'

it('partner-task-history', async () => {
  await runE2ECase({
    caseId: 'partner-task-history',
    domain: 'workbench',
    suite: 'conversation',
    groups: ['partner'],
    // 只验证不同资料边界传入本轮请求，不评价模型能否自主遵守。
    requirement: 'WB-SESSION-005',
    description: '结束后清空计划，切换伙伴后按原历史继续，删除伙伴只清除该伙伴的任务和消息。',
    fixtures: [],
    serviceMode: 'fixture',
    fixtureReason:
      '本机模型仅控制计划调用和回复。核对真实界面、模型请求与隔离库，未验证进程重启和模型理解能力。',
    prepareApplication: disableHostNotifications,
    execution: 'exclusive',
    windowMode: 'visible',
    runMode: 'single',
    execute: async (runtime) => {
      const { page } = runtime
      const chat = await startLocalChat(runtime, '任务伙伴甲')
      const findPartner = async (name: string) => {
        const all = await page.evaluate(() => window.api.partnerList())
        const partner = all.find((item) => item.name === name)
        if (!partner) throw new Error('未找到伙伴 ' + name)
        return partner.id
      }
      const first = await findPartner('任务伙伴甲')
      const reply = async (text: string) => {
        chat.reply(text)
        await page.getByText(text, { exact: true }).first().waitFor({ timeout: 10000 })
        await page
          .getByRole('button', { name: '终止本次运行', exact: true })
          .waitFor({ state: 'hidden', timeout: 5000 })
      }
      chat.reply({
        tool: 'update_plan',
        args: {
          plan: [
            { title: '核对甲记录', status: 'doing' },
            { title: '整理清单', status: 'todo' },
            { title: '复核结果', status: 'todo' }
          ]
        }
      })
      await selectWorkbenchAiPreference(page, '严谨')
      await sendWorkbenchMessage(page, '核对清单 A731')
      const progress = page.locator('[aria-label^="计划进度 "]')
      await progress.waitFor({ timeout: 10000 })
      expect(await progress.getAttribute('aria-label')).toBe('计划进度 0/3')
      await reply('甲清单已整理')
      await progress.waitFor({ state: 'detached', timeout: 5000 })

      await createPartnerThroughWorkbenchUi(page, '任务伙伴乙')
      const second = await findPartner('任务伙伴乙')
      await selectWorkbenchModel(page, 'local-e2e', { preferCustom: true })
      expect(await page.getByText('甲清单已整理', { exact: true }).count()).toBe(0)
      await selectWorkbenchAiPreference(page, '宽松')
      await sendWorkbenchMessage(page, '核对清单 B841')
      await reply('乙清单已整理')
      await page.getByTestId(workbenchSelectors.partnerItemPrefix + '-' + first).click()
      await page.getByText('甲清单已整理', { exact: true }).first().waitFor({ timeout: 5000 })
      expect(await page.getByText('乙清单已整理', { exact: true }).count()).toBe(0)
      await sendWorkbenchMessage(page, '继续处理前一份清单')
      await reply('续办完成')
      const inputs = (await collectWorkbenchLlmIoRecords(runtime)).map((record) => record.user)
      const inputB = inputs.find((input) => input.includes('核对清单 B841'))
      const continuation = inputs.find((input) => input.includes('继续处理前一份清单'))
      const inputA = inputs.find((input) => input.includes('核对清单 A731'))
      expect(inputA).toMatch(/<偏好>[^<]*只能使用知识库内容[^<]*禁止使用其他信息/u)
      expect(inputB).toMatch(/<偏好>[^<]*优先使用知识库内容/u)
      expect(inputB).not.toContain('禁止使用其他信息')
      expect(inputB).not.toContain('A731')
      expect(continuation).toContain('A731')
      expect(continuation).not.toContain('B841')

      const db = new DatabaseSync(join(runtime.userDataDir, 'app.sqlite'), { readOnly: true })
      try {
        const history = (id: string) =>
          db
            .prepare(
              'SELECT (SELECT COUNT(*) FROM ai_run WHERE partner_id = ?) AS runs, ' +
                '(SELECT COUNT(*) FROM chat_session_message_log WHERE partner_id = ?) AS messages'
            )
            .get(id, id)
        const beforeA = history(first)
        const beforeB = history(second)
        expect(beforeA?.runs).toBe(2)
        expect(beforeA?.messages).toBeGreaterThan(0)
        expect(beforeB?.runs).toBe(1)
        expect(beforeB?.messages).toBeGreaterThan(0)
        const dialog = await openWorkbenchPartnerDeleteConfirmation(runtime, first)
        await dismissWorkbenchPartnerDeleteConfirmation(dialog, 'confirm')
        await expect.poll(() => history(first)).toEqual({ runs: 0, messages: 0 })
        return { beforeB, afterB: history(second) }
      } finally {
        db.close()
      }
    },
    assert: async ({ beforeB, afterB }) => {
      expect(afterB).toEqual(beforeB)
    }
  })
}, 60000)
