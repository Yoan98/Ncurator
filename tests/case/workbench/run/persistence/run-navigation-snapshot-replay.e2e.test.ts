import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  createPartnerThroughWorkbenchUi,
  getWorkbenchPrefixLocator,
  navigateToWorkbench,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForLatestAssistantFinalAnswerText,
  waitForLatestAssistantProcess,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors
} from '../../../../harness/e2e/workbench'
import { navigateToSettingsSection } from '../../../../harness/e2e/settings'

const CASE_ID = 'run-navigation-snapshot-replay'
const PROMPT =
  '请只依据当前工作区里的资料，用 keyword 检索 Alice 和 Bob 相关内容，整理对外同步结论，并用 5 条以内项目符号回答。'
const WORKSPACE_NAME = 'Workbench Run Persistence Workspace'

describe('workbench run persistence e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: [
          // 检查切换伙伴后已完成任务的过程与答案。切换伙伴期间的实时尾标另验。
          'WB-SESSION-002-AC3',
          'WB-COMPOSER-003-AC7'
        ],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['persistence'],
        description:
          '真实 AI 输出过程中切到 Settings，完成后回到 Workbench，通过 session snapshot replay 恢复过程流和最终回答。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID,
            workspaceName: WORKSPACE_NAME
          })
          await navigateToWorkbench(page)
          const startedAtMs = Date.now()
          await sendWorkbenchMessage(page, PROMPT)
          const processLocator = await waitForLatestAssistantProcess(page)
          const processTextBeforeNavigation = ((await processLocator.textContent()) || '').trim()

          await navigateToSettingsSection(page, 'workspace')
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            startedAtMs,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          await navigateToWorkbench(page)

          const finalAnswerText = await waitForLatestAssistantFinalAnswerText(page)
          const processToggle = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantProcessTogglePrefix
          ).last()
          await processToggle.waitFor({ state: 'visible' })
          const restoredProcessCollapsed = (await processToggle.getAttribute('aria-expanded')) === 'false'
          await processToggle.click()
          const processItems = getWorkbenchPrefixLocator(
            page,
            workbenchSelectors.assistantProcessItemPrefix
          )
          await processItems.first().waitFor({ state: 'visible' })
          const processItemCount = await processItems.count()
          const finalAnswerAfterExpand = await waitForLatestAssistantFinalAnswerText(page)
          const otherName = await createPartnerThroughWorkbenchUi(page, '回放对照')
          const partners = getWorkbenchPrefixLocator(page, workbenchSelectors.partnerItemPrefix)
          await partners.filter({ hasText: otherName }).click()
          await processToggle.waitFor({ state: 'hidden' })
          await partners.filter({ hasText: setup.workspaceName }).click()
          await processToggle.waitFor({ state: 'visible' })
          const answerAfterSwitch = await waitForLatestAssistantFinalAnswerText(page)
          recordWorkbenchAiEvidence(runtime, evidence, 0.85)

          return {
            processTextBeforeNavigation,
            processItemCount,
            restoredProcessCollapsed,
            answerAfterSwitch,
            finalAnswerAfterExpand,
            finalAnswerText,
            eventTypes: evidence.events.map((event) => event.type)
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.processTextBeforeNavigation.length > 0 &&
              result.restoredProcessCollapsed &&
              result.processItemCount > 0 &&
              result.finalAnswerAfterExpand === result.finalAnswerText &&
              result.answerAfterSwitch === result.finalAnswerText &&
              result.eventTypes.includes('answer_completed') &&
              result.eventTypes.includes('run_completed') &&
              /Alice|合规负责人/u.test(result.finalAnswerText) &&
              /Bob|财务接口人/u.test(result.finalAnswerText),
            {
              name: 'workbench-run-navigation-snapshot-replay',
              message:
                'AI 输出中离开 Workbench 再返回时，应通过消息记录投影恢复过程流和最终回答，对齐 WB-COMPOSER-003-AC7。',
              data: result
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
