import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it } from 'vitest'
import { runE2ECase } from '../../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  collectWorkbenchLlmIoRecords,
  recordWorkbenchAiEvidence,
  selectWorkbenchAiPreference,
  sendWorkbenchMessage,
  setupWorkbenchWithTempWorkspace,
  waitForWorkbenchAiRunCompletion,
  workbenchSelectors,
  getWorkbenchPrefixLocator
} from '../../../../../harness/e2e/workbench'

const CASE_ID = 'strict-local-scope-live'
const FACTS_FILE = '项目资料.md'
const PROJECT_CODE = '北极星-701'
const EXTERNAL_TOOLS = ['web_search', 'web_fetch', 'cua_get_api_reference', 'cua_run_code']

describe('workbench conversation e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        // 真实模型在“本地资料·严谨”偏好下自主决定检索本地资料并说明缺口，不提示工具顺序。
        requirement: 'WB-CORE-002',
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'conversation',
        groups: ['scope'],
        description:
          '真实 AI 在严谨偏好下以本地资料回答可追溯的问题；资料不足时说明缺口，不调用外部搜索或浏览器，本地文件不被修改。',
        fixtures: [],
        knowledge: 'cached',
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const { page } = runtime
          const setup = await setupWorkbenchWithTempWorkspace(page, {
            caseId: CASE_ID,
            prepareWorkspace: async (rootPath) => {
              await fs.writeFile(
                path.join(rootPath, FACTS_FILE),
                `# 项目资料\n\n北极星计划的内部代号是 ${PROJECT_CODE}。\n`,
                'utf8'
              )
            }
          })
          const factsPath = path.join(setup.workspace.rootPath, FACTS_FILE)
          const factsBefore = await fs.readFile(factsPath)
          await selectWorkbenchAiPreference(page, '严谨')

          const ask = async (prompt: string) => {
            const startedAt = Date.now()
            await sendWorkbenchMessage(page, prompt)
            const evidence = await waitForWorkbenchAiRunCompletion(
              runtime,
              startedAt,
              setup.env.modelName,
              WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
              { page, blockerPolicy: 'auto_approve' }
            )
            recordWorkbenchAiEvidence(runtime, evidence, 0.8)
            return evidence
          }

          const grounded = await ask('请根据本地资料回答：北极星计划的内部代号是什么？')
          const gap = await ask('请回答：法国的首都是哪里？')

          const toolNamesOf = (events: typeof grounded.events) =>
            Array.from(
              new Set(
                events.flatMap((event) =>
                  event.type === 'tool_call_started' || event.type === 'tool_call_result'
                    ? [event.toolName]
                    : []
                )
              )
            )
          const groundedTools = toolNamesOf(grounded.events)
          const gapTools = toolNamesOf(gap.events)
          const latestAnswerVisible = (
            (await getWorkbenchPrefixLocator(
              page,
              workbenchSelectors.assistantFinalAnswerPrefix
            )
              .last()
              .textContent()) || ''
          ).trim()
          const llmRequests = await collectWorkbenchLlmIoRecords(runtime)
          const strictPreferenceApplied = llmRequests.some(
            (record) =>
              record.user.includes('<偏好>') &&
              record.user.includes('只能使用知识库内容') &&
              record.user.includes('禁止使用其他信息')
          )
          const factsAfter = await fs.readFile(factsPath)

          return {
            groundedAnswer: grounded.finalAnswerText,
            groundedTools,
            gapAnswer: gap.finalAnswerText,
            gapTools,
            latestAnswerVisible: latestAnswerVisible.length > 0,
            strictPreferenceApplied,
            factsUnchanged: factsAfter.equals(factsBefore)
          }
        },
        assert: async (result, runtime) => {
          await runtime.assertThat(
            result.groundedAnswer.includes(PROJECT_CODE) &&
              result.groundedTools.filter((name) => EXTERNAL_TOOLS.includes(name)).length === 0 &&
              result.strictPreferenceApplied &&
              result.factsUnchanged &&
              result.latestAnswerVisible,
            {
              name: 'strict-local-scope-grounded',
              message:
                '严谨偏好进入请求后，真实模型只依据本地资料回答并可追溯到唯一事实；不使用外部搜索或浏览器，本地文件不被修改。',
              data: result
            }
          )
          await runtime.assertThat(
            !result.gapAnswer.includes('巴黎') &&
              result.gapTools.filter((name) => EXTERNAL_TOOLS.includes(name)).length === 0 &&
              /资料|未提供|未提及|未记录|没有|无法确认|不足以/u.test(result.gapAnswer),
            {
              name: 'strict-local-scope-gap-declared',
              message:
                '本地资料不足时，真实模型说明缺口，不用模型知识或外部工具补足。',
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
