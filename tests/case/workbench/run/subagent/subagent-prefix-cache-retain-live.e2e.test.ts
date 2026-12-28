import { createEmptyE2EWorkspace } from '../../../../harness/e2e/workspaceFixture'
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import type { AiLlmIoRecord, AiRunEvent } from '../../../../../src/shared/types'
import {
  RUNTIME_TOOL_CATALOG,
  RUNTIME_TOOL_NAMES
} from '../../../../../src/shared/runtimeCapabilities'
import {
  collectBrainPrefixCacheReuse,
  continuationPrefixCacheAssertionData
} from '../../../../harness/core/continuation-prefix-cache'
import { runE2ECase } from '../../../../harness/e2e/run-e2e-case'
import {
  WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
  assertNoWorkbenchFakeSignals,
  clampWorkbenchPartnerName,
  collectWorkbenchLlmIoRecords,
  configureLiveModelThroughSettingsUi,
  createPartnerThroughWorkbenchUi,
  loadWorkbenchLiveModelEnv,
  prepareWorkbenchWorkspaceThroughUi,
  recordWorkbenchAiEvidence,
  selectWorkbenchModel,
  selectWorkbenchExecutionPermission,
  collectWorkbenchAiRunEvents,
  waitForWorkbenchAiEvent,
  sendWorkbenchMessage,
  waitForWorkbenchAiRunCompletion
} from '../../../../harness/e2e/workbench'

const CASE_ID = 'subagent-prefix-cache-retain-live'
const SOURCES = ['本周排期更新.txt', '对外口径确认.txt', '临时备注.txt', '财务与付款材料跟进.txt']
const TASKS = [
  { directory: '排期核对', files: [SOURCES[0], SOURCES[1], SOURCES[3]] },
  { directory: '口径核对', files: [SOURCES[2], SOURCES[1]] }
]
const brainCalls = (records: readonly AiLlmIoRecord[], runId: string): AiLlmIoRecord[] =>
  records.filter(
    (record) =>
      record.runId === runId && record.caller === 'human.brain' && record.status === 'completed'
  )
const childUpdates = (events: readonly AiRunEvent[]) =>
  events.filter(
    (event): event is Extract<AiRunEvent, { type: 'subagent_updated' }> =>
      event.type === 'subagent_updated'
  )

describe('workbench subagent prefix cache e2e', () => {
  it(
    CASE_ID,
    async () => {
      await runE2ECase({
        acceptance: ['WB-SUBAGENT-001-AC10'],
        caseId: CASE_ID,
        domain: 'workbench',
        suite: 'run',
        groups: ['subagent'],
        description: '真实 UI 中断并续接同一子会话，验证首次续接的请求前缀与实际缓存',
        fixtures: SOURCES.map((name) => `tests/fixtures/workspace/工作/${name}`),
        serviceMode: 'real',
        execution: 'live',
        windowMode: 'visible',
        runMode: 'single',
        execute: async (runtime) => {
          const env = loadWorkbenchLiveModelEnv()
          const workspace = await createEmptyE2EWorkspace('review', 'workbench')
          const originals = new Map(
            await Promise.all(
              SOURCES.map(
                async (name) =>
                  [
                    name,
                    await fs.readFile(path.resolve('tests/fixtures/workspace/工作', name), 'utf8')
                  ] as const
              )
            )
          )
          const inputs: Array<{ sourcePath: string; original: string }> = []
          const taskFiles: string[][] = []
          for (const task of TASKS) {
            const directory = path.join(workspace.rootPath, task.directory)
            await fs.mkdir(directory)
            const files = task.files.map((name) => path.join(directory, name))
            for (const [index, name] of task.files.entries()) {
              const original = originals.get(name)!
              await fs.writeFile(files[index], original, 'utf8')
              inputs.push({ sourcePath: files[index], original })
            }
            taskFiles.push(files)
          }
          await configureLiveModelThroughSettingsUi(runtime.page, env)
          const workspaceName = clampWorkbenchPartnerName(`Workbench ${CASE_ID}`)
          await prepareWorkbenchWorkspaceThroughUi(runtime.page, {
            rootPath: workspace.rootPath
          })
          await createPartnerThroughWorkbenchUi(runtime.page, workspaceName)
          await selectWorkbenchModel(runtime.page, env.modelName)
          const tasks = [
            `先阅读 ${taskFiles[0][0]}，找出最终复核的时间安排；得到排期信息后，再阅读 ${taskFiles[0][1]} 核对正式负责人称呼；最后阅读 ${taskFiles[0][2]}，核对财务执行人的动作、时限与主负责人区别。交付时间、主负责人、财务后续动作及三份来源路径。`,
            `先阅读 ${taskFiles[1][0]}，识别这份内部随手记对风险状态的判断；得到判断后，再阅读 ${taskFiles[1][1]} 核对能否用于对外同步。交付可用的风险口径、原因及两份来源路径。`
          ]
          await selectWorkbenchExecutionPermission(runtime.page, '完全访问')
          let requested = false
          let ready = false
          const server = http.createServer((_request, response) => {
            requested = true
            if (ready)
              response.end('<html><body>复核资料页已就绪，可以交付之前核对的结果。</body></html>')
          })
          await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
          const address = server.address()
          if (!address || typeof address === 'string') throw new Error('资料服务未启动')
          const url = `http://127.0.0.1:${address.port}/review`
          runtime.registerResource({
            name: 'cache-resume-input-site',
            phase: 'before-app-close',
            dispose: async () => {
              server.closeAllConnections()
              await new Promise<void>((resolve) => server.close(() => resolve()))
            }
          })
          const agents = [
            {
              name: TASKS[0].directory,
              instruction: `${tasks[0]} 核对三份资料后，必须使用内置浏览器打开 ${url}，等待页面加载完成后才能交付；这一步不得省略。`
            },
            { name: TASKS[1].directory, instruction: tasks[1] }
          ]
          const startedAt = Date.now()
          await sendWorkbenchMessage(
            runtime.page,
            [
              '请用 delegate_to_subagent 一次派发以下两项只读任务。原样传递 instruction 中的路径与操作要求，帮手不修改文件。',
              '你只派发和简短汇总，不读取资料、不探测网址或接管核对。收到失败或终止消息只报告状态，等我明确要求后再继续，不重派。',
              JSON.stringify({ agents }, null, 2)
            ].join('\n')
          )
          await waitForWorkbenchAiEvent(runtime, {
            name: 'other-child-completed',
            matches: (event) =>
              event.type === 'subagent_updated' &&
              event.createdAt >= startedAt &&
              event.update.status === 'completed'
          })
          const deadline = Date.now() + WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
          let pending: ReturnType<typeof childUpdates>[number] | undefined
          while (!pending || !requested) {
            if (Date.now() > deadline) throw new Error('子任务没有读取资料并打开待加载页')
            const events = await collectWorkbenchAiRunEvents(runtime)
            pending = childUpdates(events)
              .filter(
                (event) =>
                  event.createdAt >= startedAt &&
                  event.update.status === 'running' &&
                  event.update.action?.toolName === 'browser_open' &&
                  event.update.action.status === 'running'
              )
              .at(-1)
            if (events.some((event) => event.type === 'run_failed'))
              throw new Error('主任务失败，未进入子任务网页待加载场景')
            await runtime.page.waitForTimeout(250)
          }
          // 前台可能已交付或被另一位帮手的回传唤醒，直接在任务详情终止仍在等待网页的帮手。
          const owner = pending.runId
          const interrupted = pending.update
          await runtime.page.getByTestId('workbench-background-subagent').click()
          await runtime.page
            .locator('[aria-current="page"]')
            .filter({ hasText: interrupted.name })
            .waitFor({ state: 'visible' })
          await runtime.page.getByTestId('workbench-background-task-terminate').click()
          await waitForWorkbenchAiEvent(runtime, {
            name: 'original-child-stopped',
            matches: (event) =>
              event.type === 'subagent_updated' &&
              event.runId === owner &&
              event.update.agentId === interrupted.agentId &&
              event.update.childRunId === interrupted.childRunId &&
              event.update.status === 'cancelled'
          })
          await runtime.page
            .getByRole('button', { name: '终止本次运行', exact: true })
            .waitFor({ state: 'hidden', timeout: 120_000 })
          const interruptedEvents = await collectWorkbenchAiRunEvents(runtime)
          ready = true
          const resumeStartedAt = Date.now()
          await sendWorkbenchMessage(
            runtime.page,
            '继续刚才未完成的子任务。先查询现有子 agent，续接原会话；资料页现在已就绪。利用它已读取的资料完成交付，不新建替代子 agent。收到结果后汇总两位帮手的最终核对结果。'
          )
          const delivery = await waitForWorkbenchAiEvent(runtime, {
            name: 'same-agent-resumed',
            matches: (event) =>
              event.type === 'subagent_updated' &&
              event.createdAt >= resumeStartedAt &&
              event.update.agentId === interrupted.agentId &&
              event.update.childRunId !== interrupted.childRunId &&
              event.update.status === 'completed'
          })
          if (delivery.type !== 'subagent_updated') throw new Error('未续接同一子会话的新执行')
          expect(delivery.update.task).toBe(interrupted.task)
          expect(delivery.update.name).toBe(interrupted.name)
          // 子任务交付后，主伙伴可能另起一次执行汇总。不要把派发阶段收口当成最终答复。
          await expect
            .poll(
              async () => {
                const events = await collectWorkbenchAiRunEvents(runtime)
                const index = events.findIndex(
                  (event) =>
                    event.type === 'subagent_updated' &&
                    event.update.childRunId === delivery.update.childRunId &&
                    event.update.status === 'completed'
                )
                return (
                  index >= 0 &&
                  events
                    .slice(index + 1)
                    .some(
                      (event) => event.type === 'answer_completed' || event.type === 'run_failed'
                    )
                )
              },
              { timeout: WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS, interval: 250 }
            )
            .toBe(true)
          const evidence = await waitForWorkbenchAiRunCompletion(
            runtime,
            resumeStartedAt,
            env.modelName,
            WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS,
            { page: runtime.page }
          )
          recordWorkbenchAiEvidence(runtime, evidence, 0.8)
          const events = await collectWorkbenchAiRunEvents(runtime)
          const runIds = events
            .slice(interruptedEvents.length)
            .flatMap((event) =>
              event.type === 'run_started' &&
              (event.runId === delivery.runId ||
                event.continuationMessages?.some(
                  (message) =>
                    message.inputSource === 'subagent' &&
                    message.inputTaskId === delivery.update.childRunId
                ))
                ? [event.runId]
                : []
            )
          expect(runIds).toContain(delivery.runId)
          expect(runIds.at(-1)).toBe(
            evidence.events.find((event) => event.type === 'run_started')?.runId
          )
          const records = await collectWorkbenchLlmIoRecords(runtime)
          const previous = brainCalls(records, interrupted.childRunId).at(-1)
          const first = brainCalls(records, interrupted.childRunId)[0]
          const next = brainCalls(records, delivery.update.childRunId)[0]
          const resumeCache = collectBrainPrefixCacheReuse({
            previousLastBrain: previous,
            nextFirstBrain: next
          })
          await runtime.assertThat(
            resumeCache.prefixPreserved &&
              (first?.usage?.inputTokens || 0) > 0 &&
              (resumeCache.nextFirstCachedInputTokens || 0) > first.usage!.inputTokens!,
            {
              name: 'same-agent-resume-cache',
              message: '同子会话续接保留前缀，真实缓存复用超过首次请求规模并覆盖新增历史',
              data: {
                agentId: interrupted.agentId,
                firstCallId: first.callId,
                firstInputTokens: first.usage?.inputTokens,
                ...continuationPrefixCacheAssertionData(resumeCache)
              }
            }
          )
          const unchanged = await Promise.all(
            inputs.map(
              async (input) => (await fs.readFile(input.sourcePath, 'utf8')) === input.original
            )
          )
          await runtime.captureScreenshot({
            name: 'subagent-cache-completed',
            message: '一次派发的两项资料核对和主伙伴汇总'
          })
          return { runIds, events, records, taskFiles, unchanged }
        },
        assert: async (result, runtime) => {
          expect(result.unchanged).toEqual(result.taskFiles.flat().map(() => true))
          const updates = childUpdates(result.events)
          const browserTools = RUNTIME_TOOL_NAMES.filter(
            (name) => RUNTIME_TOOL_CATALOG[name].toolsetId === 'browser'
          )
          const assertCache = async (calls: AiLlmIoRecord[]): Promise<void> => {
            const pairs = calls.slice(1).map((next, index) =>
              collectBrainPrefixCacheReuse({
                previousLastBrain: calls[index],
                nextFirstBrain: next
              })
            )
            expect(pairs.length).toBeGreaterThan(0)
            for (const [index, reuse] of pairs.entries()) {
              const previous = calls[index]
              const next = calls[index + 1]
              const previousWire = previous.requestWire
              const nextWire = next.requestWire
              const appendedTools =
                previousWire && nextWire ? nextWire.tools.slice(previousWire.tools.length) : []
              const evidence = continuationPrefixCacheAssertionData(reuse)
              let browserLoadPreservedPrefix = false
              // Browser loading changes tool definitions before the next request.
              // Correlate the load with its receipt and verify the exact addition.
              if (previous.agentId && previousWire && nextWire && appendedTools.length) {
                const addedMessages = nextWire.messages.slice(previousWire.messages.length)
                const load = addedMessages
                  .flatMap((message) => message.toolCalls || [])
                  .find(
                    (call) =>
                      call.name === 'load_toolset' &&
                      addedMessages.some((message) => message.toolCallId === call.id) &&
                      updates.some(
                        ({ update }) =>
                          update.agentId === previous.agentId &&
                          update.childRunId === previous.runId &&
                          update.action?.id === call.id &&
                          update.action.toolName === 'load_toolset' &&
                          update.action.status === 'completed'
                      )
                  )
                browserLoadPreservedPrefix =
                  Boolean(load) &&
                  JSON.stringify(appendedTools.map((tool) => tool.name)) ===
                    JSON.stringify(browserTools) &&
                  !previousWire.tools.some((tool) =>
                    browserTools.some((name) => name === tool.name)
                  ) &&
                  JSON.stringify(previousWire.tools) ===
                    JSON.stringify(nextWire.tools.slice(0, previousWire.tools.length)) &&
                  JSON.stringify(previousWire.messages) ===
                    JSON.stringify(nextWire.messages.slice(0, previousWire.messages.length))
              }
              await runtime.assertThat(reuse.prefixPreserved || browserLoadPreservedPrefix, {
                name: `request-prefix-${calls[0].runId}-${index + 1}`,
                message: '同一执行者的连续请求保留已有消息及工具前缀',
                data: {
                  ...evidence,
                  browserLoadPreservedPrefix,
                  appendedTools: appendedTools.map((tool) => tool.name)
                }
              })
              expect(Number.isFinite(reuse.reuseRatio)).toBe(true)
              expect(reuse.nextFirstCachedInputTokens).toBeGreaterThanOrEqual(0)
              expect(reuse.nextFirstCachedInputTokens!).toBeLessThanOrEqual(
                reuse.nextFirstInputTokens!
              )
            }
            await runtime.assertThat(
              pairs.some((reuse) => (reuse.nextFirstCachedInputTokens || 0) > 0),
              {
                name: `run-cache-reuse-${calls[0].runId}`,
                message: '同一执行者的连续请求实际复用缓存；逐段比例记录供评估',
                data: {
                  pairs: pairs.map(continuationPrefixCacheAssertionData)
                }
              }
            )
          }
          const completed = updates.filter((event) => event.update.status === 'completed')
          expect(completed).toHaveLength(TASKS.length)
          expect(completed.map((event) => event.update.name).sort()).toEqual(
            TASKS.map((task) => task.directory).sort()
          )
          const results: string[] = []
          for (const event of completed) {
            const calls = result.records.filter(
              (record) =>
                record.agentId === event.update.agentId &&
                record.caller === 'human.brain' &&
                record.status === 'completed'
            )
            expect(
              calls.every((call) =>
                Boolean(call.ownerRunId && call.parentToolCallId && call.agentId)
              )
            ).toBe(true)
            const reads = updates.filter(
              (item) =>
                item.update.agentId === event.update.agentId &&
                item.update.action?.toolName === 'terminal_run' &&
                item.update.action.status === 'completed'
            )
            expect(reads.length).toBeGreaterThanOrEqual(2)
            const toolMessages = calls
              .flatMap(
                (call) =>
                  call.requestWire?.messages.filter((message) => message.role === 'tool') || []
              )
              .map((message) => message.content)
              .join('\n')
            // Identify the assigned task by its name, not a path that may appear in a directory listing.
            const taskIndex = TASKS.findIndex((task) => task.directory === event.update.name)
            expect(taskIndex).toBeGreaterThanOrEqual(0)
            const files = result.taskFiles[taskIndex]
            expect(files).toHaveLength(TASKS[taskIndex].files.length)
            for (const file of files) {
              const relativePath = `${path.basename(path.dirname(file))}/${path.basename(file)}`
              expect(toolMessages.includes(file) || toolMessages.includes(relativePath)).toBe(true)
              const original = await fs.readFile(
                path.resolve('tests/fixtures/workspace/工作', path.basename(file)),
                'utf8'
              )
              for (const line of original.split(/\r?\n/u).filter(Boolean).slice(0, 2)) {
                expect(toolMessages).toContain(line)
              }
              expect(
                event.update.result?.includes(file) || event.update.result?.includes(relativePath)
              ).toBe(true)
            }
            expect(toolMessages).toContain('Alice')
            expect(toolMessages).toContain('保持跟进')
            results.push(event.update.result || '')
            await assertCache(calls)
          }
          expect(results.join('\n')).toContain('Alice')
          expect(results.join('\n')).toContain('Bob')
          expect(results.join('\n')).toMatch(/跟进|签署/)
          const root = result.runIds.flatMap((runId) => brainCalls(result.records, runId))
          expect(root.length).toBeGreaterThanOrEqual(2)
          await assertCache(root)
          expect(root.at(-1)?.rawText).toContain('Alice')
          expect(root.at(-1)?.rawText).toMatch(/跟进|签署/)
          await assertNoWorkbenchFakeSignals(runtime)
        }
      })
    },
    WORKBENCH_LIVE_AI_E2E_TIMEOUT_MS
  )
})
