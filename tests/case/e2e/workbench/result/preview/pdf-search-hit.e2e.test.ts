import path from 'node:path'
import { expect, it } from 'vitest'
import { disableHostNotifications, startLocalChat } from '../../../../../harness/e2e/localChat'
import { ensureE2EModelReady } from '../../../../../harness/e2e/modelFixture'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  createTemporaryWorkbenchWorkspace,
  prepareWorkbenchWorkspaceThroughUi,
  sendWorkbenchMessage,
  waitForWorkbenchAiEvent,
  WORKBENCH_RESULT_E2E_TIMEOUT_MS
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'pdf-search-hit'
it(
  CASE_ID,
  async () => {
    await runE2ECase({
      caseId: CASE_ID,
      requirement: 'WB-PANEL-003',
      domain: 'workbench',
      suite: 'result',
      groups: ['preview'],
      description: '从知识库回答中的合同链接打开命中页，仍可滚动查看前页。',
      fixtures: ['tests/fixtures/workspace/合同/星河项目服务合同.pdf'],
      knowledge: 'cold',
      extraEnv: { NCURATOR_MODELS_PATH: await ensureE2EModelReady() },
      serviceMode: 'fixture',
      fixtureReason: '本机服务只指定模型的检索调用和回答链接，实际索引、命中页和预览均由桌面完成。',
      prepareApplication: disableHostNotifications,
      execution: 'exclusive',
      windowMode: 'visible',
      runMode: 'single',
      execute: async (runtime) => {
        const { page } = runtime
        const { rootPath } = await createTemporaryWorkbenchWorkspace(CASE_ID)
        await prepareWorkbenchWorkspaceThroughUi(page, { rootPath })
        const chat = await startLocalChat(runtime, '合同查询')
        const file = path.join(rootPath, '合同', '星河项目服务合同.pdf')
        chat.reply({ tool: 'load_toolset', args: { toolsetNames: ['kb-retrieval'] } })
        chat.reply({ tool: 'kb_search', args: { queryText: 'P1', strategy: 'keyword' } })
        chat.reply('[查看验收条款](<' + file.replaceAll('\\', '/') + '>)')
        await sendWorkbenchMessage(page, '查找合同中 P1 故障的验收标准')
        const hit = await waitForWorkbenchAiEvent(runtime, {
          name: 'PDF 检索命中',
          timeoutMs: 30000,
          matches: (event) => event.type === 'tool_call_result' && event.toolName === 'kb_search'
        })
        expect(hit).toMatchObject({
          result: {
            ok: true,
            data: {
              items: expect.arrayContaining([
                expect.objectContaining({
                  filePath: file,
                  text: expect.stringContaining('P1'),
                  metadata: JSON.stringify({ page: 2 })
                })
              ])
            }
          }
        })
        await waitForWorkbenchAiEvent(runtime, {
          name: '交付合同链接',
          timeoutMs: 30000,
          matches: (event) => event.type === 'run_completed'
        })
        await page.getByText('查看验收条款', { exact: true }).click()
        const viewer = page.locator('#my-pdf-renderer')
        const first = viewer.locator('[data-pdf-page="1"]')
        const second = viewer.locator('[data-pdf-page="2"]')
        await first.locator('canvas').waitFor({ state: 'visible' })
        await second.locator('.textLayer').getByText(/P1/).first().waitFor({ state: 'visible' })
        const visible = () =>
          viewer.evaluate((element) => {
            const bounds = element.getBoundingClientRect()
            return Array.from(element.querySelectorAll('[data-pdf-page]'))
              .find((node) => {
                const rect = node.getBoundingClientRect()
                return rect.top < bounds.top + 48 && rect.bottom > bounds.top + 48
              })
              ?.getAttribute('data-pdf-page')
          })
        await expect.poll(visible, { timeout: 5000 }).toBe('2')
        await runtime.captureScreenshot({
          name: 'pdf-hit',
          message: '打开合同后自动定位到第二页的验收条款。'
        })
        await viewer.hover()
        await page.mouse.wheel(0, -1500)
        await expect.poll(visible).toBe('1')
        return viewer.locator('[data-pdf-page]').count()
      },
      assert: async (pages, runtime) => {
        await runtime.assertThat(pages === 2, {
          name: 'pdf-whole-document',
          message: '从命中页滚回首页后，预览仍保留两页合同。'
        })
      }
    })
  },
  WORKBENCH_RESULT_E2E_TIMEOUT_MS
)
