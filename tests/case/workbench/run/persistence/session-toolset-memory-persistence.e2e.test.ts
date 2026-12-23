import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  recordWorkbenchAiEvidence,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForWorkbenchAiRunCompletion
} from '../../../../harness/e2e/workbench'
import type { AiRunEvent } from '../../../../../src/shared/types'

const CASE_ID = 'session-skill-memory-persistence'
const FIRST_PROMPT = '请查询当前伙伴的定时任务，告诉我共有几项。只查询，不做任何修改。'
const SECOND_PROMPT =
  '请再查一次当前伙伴的定时任务，告诉我其中已启用的有几项。只查询，不做任何修改。'

const getHumanSteps = (events: AiRunEvent[]) =>
  events.filter(
    (event): event is Extract<AiRunEvent, { type: 'human_step' }> => event.type === 'human_step'
  )

describe('workbench run e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: ['WB-SESSION-005-AC1', 'WB-SESSION-005-AC2', 'WB-SESSION-005-AC3'],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['persistence'],
        description:
          '真实 Workbench 同一会话的多轮 AI run 应共享已加载的 定时任务工具组，后续 run 不需要重新 toolset_loading。',
        fixtures: ['tests/fixtures/workspace'],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, { caseId: CASE_ID })

          const firstStartedAtMs = Date.now()
          await sendWorkbenchMessage(page, FIRST_PROMPT)
          const firstEvidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            firstStartedAtMs,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, firstEvidence, 0.8)

          const secondStartedAtMs = Date.now()
          await sendWorkbenchMessage(page, SECOND_PROMPT)
          const secondEvidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            secondStartedAtMs,
            setup.env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page, blockerPolicy: 'auto_approve' }
          )
          recordWorkbenchAiEvidence(runtime, secondEvidence, 0.8)

          return {
            bothQueried: [firstEvidence, secondEvidence].every(
              ({ events }) =>
                events.some(
                  (e) =>
                    e.type === 'tool_call_result' &&
                    e.toolName === 'scheduled_task_list' &&
                    e.result?.ok
                ) &&
                !events.some(
                  (e) => e.type === 'tool_call_started' && e.toolName === 'scheduled_task_create'
                )
            ),
            firstHumanSteps: getHumanSteps(firstEvidence.events),
            secondHumanSteps: getHumanSteps(secondEvidence.events),
            firstFinalAnswer: firstEvidence.finalAnswerText,
            secondFinalAnswer: secondEvidence.finalAnswerText
          }
        },
        assert: async (result, runtime) => {
          const firstToolsetLoadingSteps = result.firstHumanSteps.filter(
            (step) => step.action === 'load_toolset'
          )
          const secondToolsetLoadingSteps = result.secondHumanSteps.filter(
            (step) => step.action === 'load_toolset'
          )
          const secondBrainSteps = result.secondHumanSteps.filter(
            (step) => step.action === 'brain_decision'
          )

          await runtime.assertThat(
            result.bothQueried &&
              firstToolsetLoadingSteps.some((step) => step.toolsetId === 'scheduled-tasks') &&
              secondToolsetLoadingSteps.length === 0 &&
              secondBrainSteps.some(
                (step) =>
                  step.loadedToolsetIds.includes('scheduled-tasks') &&
                  step.availableToolNames.includes('scheduled_task_list')
              ) &&
              result.firstFinalAnswer.trim().length > 0 &&
              result.secondFinalAnswer.trim().length > 0,
            {
              name: 'workbench-session-toolset-memory-persists-across-runs',
              message:
                'Workbench 同一会话第二轮应直接恢复第一轮加载的 scheduled-tasks 工具组，不应重新执行 toolset_loading。',
              data: {
                firstToolsetLoadingSteps,
                secondToolsetLoadingSteps,
                secondBrainSteps,
                firstFinalAnswer: result.firstFinalAnswer,
                secondFinalAnswer: result.secondFinalAnswer
              }
            }
          )
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS * 2
  )
})
