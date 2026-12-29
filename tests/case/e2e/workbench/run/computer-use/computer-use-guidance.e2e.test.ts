import { it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import { openEditorScenario } from '../../../../../harness/e2e/computerUse'
import { WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS } from '../../../../../harness/e2e/workbench'

const CASE_ID = 'computer-use-guidance'
it(
  CASE_ID,
  async () => {
    await runE2ECase({
      requirement: 'WB-BLOCKER-004',
      caseId: CASE_ID,
      domain: 'workbench',
      suite: 'run',
      groups: ['computer-use'],
      execution: 'exclusive',
      serviceMode: 'real',
      windowMode: 'visible',
      knowledge: 'none',
      runMode: 'single',
      description: '在应用授权卡发送指导，检查原任务收到指导且文档保持原样。',
      fixtures: [],
      execute: async (runtime) => {
        const editor = await openEditorScenario(runtime, CASE_ID)
        const task = await editor.start('不应写入')
        const guidance = '计划有变，请保留原文，不再操作电脑，也不用再申请权限。接下来我自己处理。'
        await task.choose('application', { guidance })
        const { events } = await task.complete(editor.initial)
        const decision = events.findIndex((event) => event.type === 'approval_batch_decision')
        const after = events.slice(decision + 1)
        const results = after
          .filter((event) => event.type === 'tool_call_result')
          .filter((event) => event.toolName === 'cua_run_code')
        const result = results[0]
        if (!result) throw new Error('指导提交后缺少电脑操作结果')
        const request = (await runtime.collectSignals()).llmIoEntries
          .map(({ record }) => record)
          .find(
            (record) =>
              record.runId === result.runId &&
              record.caller === 'human.brain' &&
              record.requestWire?.messages.some(
                (message) => message.toolCallId === result.toolCallId
              )
          )
        const deliveries =
          request?.requestWire?.messages.filter((message) => message.content.includes(guidance)) ??
          []
        return {
          completed:
            decision >= 0 && results.length === 1 && result.result?.ok === true && !result.error,
          delivered:
            deliveries.length === 1 &&
            deliveries[0].role === 'tool' &&
            deliveries[0].toolCallId === result.toolCallId &&
            deliveries[0].content.endsWith('\n' + guidance),
          retried: after.some(
            (event) => event.type === 'tool_call_started' && event.toolName === 'cua_run_code'
          )
        }
      },
      assert: async (result, runtime) => {
        await runtime.assertThat(result.completed && result.delivered && !result.retried, {
          name: CASE_ID,
          message: '指导原文随原调用的一条正常工具结果进入模型请求，后续没有重试电脑操作',
          data: result
        })
      }
    })
  },
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
)
