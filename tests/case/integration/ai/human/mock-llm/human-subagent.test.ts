import {textReadCommand} from '../../../../../harness/backend/aiToolHarness'
import { readReviewPart, storyText } from '../../../../../harness/backend/docxReviewAssertions'
import fs from 'node:fs/promises'
import path from 'node:path'
import mammoth from 'mammoth'
import { createAiRunContext } from '../../../../../../src/main/services/ai/runtime'
import { createContextCompactionNode } from '../../../../../../src/main/services/ai/human/node/contextCompactionNode'
import { createHumanRuntimeCache } from '../../../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { createInitialHumanState } from '../../../../../../src/main/services/ai/human/state/schema'
import { describe, it, expect } from 'vitest'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  createAiServiceTestRunner,
  createChatServiceTestRunner
} from '../../../../../harness/backend/aiServiceHarness'
import type { ScriptedLlmCall, ScriptedLlmStep } from '../../../../../harness/backend/test-types'
import {
  buildCompleteTaskDecision,
  buildLoadToolsetsDecision,
  buildToolDecision,
  collectTerminalReviewCommandIds
} from '../testUtils'
import {
  projectMessageLogRecords,
  repairInterruptedToolCalls
} from '../../../../../../src/main/services/ai/human/memory/transcript'
import { messagesFromLogEntries } from '../../../../../../src/main/services/ai/human/memory/conversationLogMessages'
import { createSqliteTranscript } from '../../../../../../src/main/services/ai/human/memory/sqliteTranscript'
import { collectBrainPrefixCacheReuse } from '../../../../../harness/core/continuation-prefix-cache'
import { AiFileChangeService } from '../../../../../../src/main/services/ai/fileChanges/AiFileChangeService'
import { terminalSessionManager } from '../../../../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import type {
  AiRunEvent,
  ChatMessageLogEntry,
  SubagentUpdate
} from '../../../../../../src/shared/types'

const complete = (text: string) => buildCompleteTaskDecision({ summary: text })
const loadSubagent = () =>
  buildLoadToolsetsDecision({ toolsetNames: ['subagent'], summary: '加载子 Agent 工具组' })
const delegate = (agents: Array<{ name: string; instruction: string }>) =>
  buildToolDecision({
    toolName: 'delegate_to_subagent',
    args: { agents },
    summary: '并行处理独立任务'
  })
const steps = (
  execute: (
    call: ScriptedLlmCall
  ) => ReturnType<typeof complete> | Promise<ReturnType<typeof complete>>
): ScriptedLlmStep[] => Array.from({ length: 30 }, () => execute)
const isChild = (call: ScriptedLlmCall): boolean => /<用户诉求>\n(?:CHILD_|PHASE_)/.test(call.user)

const waitForChildUpdates = async (
  events: AiRunEvent[],
  status: SubagentUpdate['status'],
  count: number,
  name?: string
): Promise<void> => {
  await expect
    .poll(
      () =>
        events.filter(
          (event) =>
            event.type === 'subagent_updated' &&
            event.update.status === status &&
            (!name || event.update.name === name)
        ).length,
      { timeout: 15_000 }
    )
    .toBe(count)
}

describe('temporary subagents through production AiRunService', () => {
  it('human-subagent-approval', async () => {
    await runBackendCase({
      caseId: 'human-subagent-approval',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      harnessMode: 'mock-llm',
      fixtures: [],
      runMode: 'single',
      description: '生产提交、同实例审批续跑、FIFO、拒绝指导和取消清理',
      execute: async (runtime) => {
        const waitFor = async (check: () => boolean | Promise<boolean>) => {
          const deadline = Date.now() + 90000
          while (!(await check())) {
            if (Date.now() > deadline) throw new Error('approval evidence timed out')
            await new Promise<void>((resolve) => setTimeout(resolve, 20))
          }
        }
        const exists = async (target: string) =>
          fs.stat(target).then(
            () => true,
            () => false
          )
        const results: Array<{
          mode: string
          status?: string
          approvals: number
          reviewCalls: number
          executed: boolean
        }> = []
        for (const mode of [
          'approve',
          'reject',
          'guide',
          'auto',
          'rule',
          'review_error',
          'full_access'
        ]) {
          const target = path.join(runtime.workspaceRoot, mode)
          let rootCalls = 0
          let childCalls = 0
          const childInputs: string[] = []
          const runner = await createChatServiceTestRunner(runtime, {
            partnerId: `approval-${mode}`,
            userInput: 'PARENT_SECRET 独立完成任务',
            executionPermission: mode === 'full_access' ? 'full_access' : 'review',
            llmScript: {
              'human.brain': steps((call) => {
                if (!isChild(call)) {
                  const step = ++rootCalls
                  if (step === 1) return loadSubagent()
                  if (step === 2)
                    return delegate([
                      {
                        name: '公式海豹',
                        instruction: `CHILD_${mode.toUpperCase()} 独立创建核对目录`
                      }
                    ])
                  return complete('收到独立任务结果')
                }
                childInputs.push(call.user)
                childCalls += 1
                return childCalls === 1
                  ? buildToolDecision({
                      toolName: 'terminal_run',
                      args: {
                        command:
                          mode === 'rule'
                            ? process.platform === 'win32'
                              ? 'Get-Location'
                              : 'pwd'
                            : `mkdir "${target}"`,
                        description: '创建核对目录'
                      },
                      summary: '创建任务结果目录'
                    })
                  : complete('RESULT 独立任务处理完成')
              }),
              'human.terminal_review': Array.from({ length: 8 }, () => (call: ScriptedLlmCall) => {
                if (mode === 'review_error') throw new Error('review provider unavailable')
                return {
                  decisions: collectTerminalReviewCommandIds(call.user).map((commandId) => ({
                    commandId,
                    decision: mode === 'auto' ? 'auto_approve' : 'needs_human_review',
                    reason: '授权范围待确认'
                  }))
                }
              })
            }
          })
          const run = await runner.submit()
          try {
            const manual = ['approve', 'reject', 'guide', 'review_error'].includes(mode)
            if (manual) {
              await waitFor(() =>
                runner.events.some((event) => event.type === 'approval_batch_required')
              )
              const request = runner.events.find(
                (event) => event.type === 'approval_batch_required'
              )!
              if (request.type !== 'approval_batch_required') throw new Error('missing approval')
              expect(await exists(target)).toBe(false)
              expect(request.runId).toBe(run.runId)
              expect(request.source?.name).toBe('公式海豹')
              const childId = request.source!.childRunId
              expect(
                runner.events.some(
                  (event) =>
                    event.type === 'subagent_updated' &&
                    event.update.childRunId === childId &&
                    event.update.agentId === request.source?.agentId
                )
              ).toBe(true)
              expect(
                runner.events.some(
                  (event) =>
                    event.type === 'subagent_updated' &&
                    event.update.childRunId === childId &&
                    event.update.status === 'waiting_approval'
                )
              ).toBe(true)
              const action = mode === 'reject' ? 'reject' : mode === 'guide' ? 'guide' : 'approve'
              expect(
                (
                  await runner.service.decideApprovalBatch({
                    runId: run.runId,
                    batchId: request.batchId,
                    decisions: request.items.map((item) => ({
                      itemId: item.itemId,
                      action,
                      message: action === 'guide' ? '不要创建目录，仅报告现状' : undefined
                    }))
                  })
                ).success
              ).toBe(true)
              await waitForChildUpdates(runner.events, 'completed', 1)
              expect(
                runner.events.some(
                  (event) =>
                    event.type === 'subagent_updated' &&
                    event.update.childRunId === childId &&
                    event.update.status === 'completed'
                )
              ).toBe(true)
              if (action === 'guide')
                expect(childInputs.at(-1)).toContain('不要创建目录，仅报告现状')
              if (action === 'reject') expect(childInputs.at(-1)).toMatch(/拒绝|reject/)
              const logs = await runtime.storageService.chatMessageLog.listByRun(run.runId)
              expect(
                logs.find(
                  (record) =>
                    record.entry.kind === 'annotation' &&
                    record.entry.eventType === 'approval_decided'
                )?.entry
              ).toMatchObject({ payload: { source: { childRunId: childId } } })
              expect(
                (
                  await runner.service.decideApprovalBatch({
                    runId: run.runId,
                    batchId: request.batchId,
                    decisions: request.items.map((item) => ({
                      itemId: item.itemId,
                      action: 'approve'
                    }))
                  })
                ).success
              ).toBe(false)
            }
            const stored = await run.wait()
            await waitForChildUpdates(runner.events, 'completed', 1)
            expect(childInputs.every((input) => !input.includes('PARENT_SECRET'))).toBe(true)
            for (const record of runner.io.filter(
              (item) => item.caller === 'human.terminal_review'
            )) {
              expect(record.user).toContain(`CHILD_${mode.toUpperCase()} 独立创建核对目录`)
              expect(record.user).not.toContain('PARENT_SECRET')
            }
            const executed = await exists(target)
            expect(executed).toBe(!['reject', 'guide', 'rule'].includes(mode))
            const actions = runner.events.filter(
              (event) =>
                event.type === 'subagent_updated' &&
                event.update.action?.toolName === 'terminal_run' &&
                event.update.action.status === 'completed'
            )
            expect(actions).toHaveLength(['reject', 'guide'].includes(mode) ? 0 : 1)
            const approvals = runner.events.filter(
              (event) => event.type === 'approval_batch_required'
            ).length
            const reviewCalls = runner.io.filter(
              (record) => record.caller === 'human.terminal_review' && record.status === 'completed'
            ).length
            if (!manual) expect(approvals).toBe(0)
            if (mode === 'rule' || mode === 'full_access') expect(reviewCalls).toBe(0)
            results.push({ mode, status: stored?.status, executed, approvals, reviewCalls })
          } finally {
            await runner.service.disposeBackgroundTasks()
            await run.wait()
          }
        }

        // Three pending approvals occupy all slots. A fourth can start only after one finishes.
        const targets = ['FIRST', 'SECOND', 'THIRD', 'FOURTH', 'FIFTH'].map((name) => ({
          name,
          path: path.join(runtime.workspaceRoot, name)
        }))
        let rootCalls = 0
        let releaseRoot = () => {}
        const rootCanFinish = new Promise<void>((resolve) => {
          releaseRoot = resolve
        })
        const childCalls = new Map<string, number>()
        const baseline = path.join(runtime.workspaceRoot, 'before-stop.txt')
        await fs.writeFile(baseline, 'original protected')
        const runner = await createChatServiceTestRunner(runtime, {
          partnerId: 'approval-fifo',
          userInput: '五项独立核对',
          executionPermission: 'review',
          llmScript: {
            'human.brain': steps(async (call) => {
              if (!isChild(call)) {
                const step = ++rootCalls
                if (step === 1) return loadSubagent()
                if (step === 2)
                  return delegate(
                    targets.map(({ name }) => ({ name, instruction: `CHILD_${name} 核对` }))
                  )
                await rootCanFinish
                return complete('结果汇总')
              }
              const name = call.user.match(/<用户诉求>\nCHILD_([A-Z]+)/)![1]
              const count = (childCalls.get(name) || 0) + 1
              childCalls.set(name, count)
              if (name === 'FIRST' && count === 1)
                return buildToolDecision({
                  toolName: 'file_edit',
                  args: {
                    sourcePath: baseline,
                    edits: [{ oldText: 'original', newText: 'saved' }]
                  },
                  summary: '保存已有修改'
                })
              if (count === (name === 'FIRST' ? 2 : 1))
                return buildToolDecision({
                  toolName: 'terminal_run',
                  args: {
                    command: `mkdir "${targets.find((item) => item.name === name)!.path}"`,
                    description: '创建核对结果目录'
                  },
                  summary: '准备核对目录'
                })
              return complete(`RESULT_${name}`)
            }),
            'human.terminal_review': Array.from({ length: 8 }, () => (call: ScriptedLlmCall) => ({
              decisions: collectTerminalReviewCommandIds(call.user).map((commandId) => ({
                commandId,
                decision: 'needs_human_review',
                reason: '等待授权'
              }))
            }))
          }
        })
        const run = await runner.submit()
        try {
          await waitFor(
            async () =>
              (await runtime.storageService.chatMessageLog.listByRun(run.runId)).filter(
                (record) =>
                  record.entry.kind === 'annotation' &&
                  record.entry.eventType === 'approval_requested'
              ).length === 3
          )
          expect(childCalls.size).toBe(3)
          const queued = () =>
            runner.service
              .listBackgroundTasks(runner.partnerId)
              .filter((task) => task.status === 'queued')
          expect(queued().map((task) => task.name)).toEqual(['FOURTH', 'FIFTH'])
          expect(
            runner.events.filter((event) => event.type === 'approval_batch_required')
          ).toHaveLength(1)
          const current = (await runtime.storageService.aiRun.getRun(run.runId))!.pendingApproval!
          expect(
            await exists(targets.find((item) => item.name === current.source!.name)!.path)
          ).toBe(false)
          expect(
            (
              await runner.service.decideApprovalBatch({
                runId: run.runId,
                batchId: current.batchId,
                decisions: current.items.map((item) => ({ itemId: item.itemId, action: 'approve' }))
              })
            ).success
          ).toBe(true)
          await waitFor(async () => {
            const pending = (await runtime.storageService.aiRun.getRun(run.runId))?.pendingApproval
            return !!pending && pending.batchId !== current.batchId
          })
          await waitForChildUpdates(runner.events, 'completed', 1)
          await waitFor(
            async () =>
              (await runtime.storageService.chatMessageLog.listByRun(run.runId)).filter(
                (record) =>
                  record.entry.kind === 'annotation' &&
                  record.entry.eventType === 'approval_requested'
              ).length === 4
          )
          expect(queued().map((task) => task.name)).toEqual(['FIFTH'])
          expect(
            await exists(targets.find((item) => item.name === current.source!.name)!.path)
          ).toBe(true)
          const pending = (await runtime.storageService.aiRun.getRun(run.runId))!.pendingApproval!
          expect(pending.source!.childRunId).not.toBe(current.source!.childRunId)
          const snapshot = await runner.service.getPartnerSnapshot(runner.partnerId)
          expect(snapshot.activeRuns[0].pendingApproval?.source).toEqual(pending.source)
          const records = await runtime.storageService.chatMessageLog.listByRun(run.runId)
          const repaired = repairInterruptedToolCalls(
            messagesFromLogEntries(records.map((record) => record.entry)),
            records
          )
          expect(
            repaired
              .filter((message) => message.getType() === 'tool')
              .map((message) => message.content)
              .join(' ')
          ).toContain('已将任务派发给子 agent')
          await runner.service.cancelRun(run.runId)
          releaseRoot()
          const stored = await run.wait()
          expect(stored?.status).toBe('cancelled')
          expect(stored?.pendingApproval).toBeUndefined()
          expect(
            (
              await runner.service.decideApprovalBatch({
                runId: run.runId,
                batchId: pending.batchId,
                decisions: pending.items.map((item) => ({ itemId: item.itemId, action: 'approve' }))
              })
            ).success
          ).toBe(false)
          expect(await fs.readFile(baseline, 'utf8')).toBe('saved protected')
          const changes = (
            await runtime.storageService.aiFileChange.listRecords({ runId: run.runId })
          ).items
          expect(changes).toHaveLength(1)
          expect(changes[0]).toMatchObject({ runId: run.runId, partnerId: runner.partnerId })
          expect(
            await exists(targets.find((item) => item.name === pending.source!.name)!.path)
          ).toBe(false)
          expect(
            runner.events.filter(
              (event) => event.type === 'subagent_updated' && event.update.status === 'cancelled'
            )
          ).toHaveLength(4)
          expect(childCalls.has('FIFTH')).toBe(false)
          expect(queued()).toHaveLength(0)
          expect(
            (await runtime.storageService.chatMessageLog.listByRun(run.runId)).filter(
              (record) =>
                record.entry.kind === 'annotation' &&
                record.entry.eventType === 'approval_cancelled'
            )
          ).toHaveLength(3)
        } finally {
          releaseRoot()
          await runner.service.disposeBackgroundTasks()
          await run.wait()
        }
        return { results, events: runner.events }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.results.every((item) => item.status === 'completed'),
          {
            name: 'approval-public-execution-chain',
            message: '允许拒绝指导与自动放行均完成原子任务',
            data: result.results
          }
        )
      }
    })
  })

  it('human-subagent-isolation', async () => {
    await runBackendCase({
      caseId: 'human-subagent-isolation',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      harnessMode: 'mock-llm',
      fixtures: [],
      runMode: 'single',
      description: '独立上下文、并行派发及统一结果投递',
      execute: async (runtime) => {
        const inputs: string[] = []
        let parentCalls = 0
        let active = 0
        let peak = 0
        const first = Promise.withResolvers<void>()
        const rest = Promise.withResolvers<void>()
        const runner = await createAiServiceTestRunner(runtime, {
          userInput: 'PARENT_SECRET 只存在主聊天',
          abortSignal: new AbortController().signal,
          llmScript: {
            'human.brain': steps(async (call) => {
              if (!isChild(call)) {
                parentCalls += 1
                if (parentCalls === 1) return loadSubagent()
                if (parentCalls === 2)
                  return buildToolDecision({
                    toolName: 'delegate_to_subagent',
                    args: {
                      agents: [
                        { name: '海豹', agentId: 'missing', instruction: 'CHILD_INVALID 不应执行' }
                      ]
                    },
                    summary: '续接参数校验'
                  })
                if (parentCalls === 3) {
                  expect(call.user).toContain('agents[0]')
                  expect(call.user).toContain('agentId')
                  expect(call.user).toContain('name')
                }
                return parentCalls === 3
                  ? delegate([
                      { name: '海豹', instruction: 'CHILD_ALPHA 独立查验 A' },
                      { name: '水獭', instruction: 'CHILD_BETA 独立查验 B' },
                      { name: '松鼠', instruction: 'CHILD_GAMMA 独立查验 C' },
                      { name: '狐狸', instruction: 'CHILD_DELTA 独立查验 D' },
                      ...Array.from({ length: 8 }, (_, index) => ({
                        name: `飞鸟${index + 1}`,
                        instruction: `CHILD_EXTRA_${index + 1} 独立查验`
                      }))
                    ])
                  : complete('主伙伴汇集完成')
              }
              inputs.push(call.user)
              const task = call.user.match(/CHILD_([A-Z_0-9]+)/)?.[1] || ''
              active += 1
              peak = Math.max(peak, active)
              await (task === 'ALPHA' ? first.promise : rest.promise)
              active -= 1
              return complete(`RESULT_${task} 核对完成`)
            })
          }
        })
        const output = await runner.run()
        try {
          await expect.poll(() => inputs.length).toBe(3)
          const agents = runtime.storageService.subagent.list(runner.payload.partnerId)
          expect(agents.filter((agent) => agent.status === 'queued')).toHaveLength(9)
          first.resolve()
          // A single free slot starts the fourth task while two siblings are still busy.
          await expect.poll(() => inputs.length).toBe(4)
          expect(inputs[3]).toContain('CHILD_DELTA')
        } finally {
          first.resolve()
          rest.resolve()
        }
        await waitForChildUpdates(runner.events, 'completed', 12)
        const records = await runtime.storageService.chatMessageLog.list(runner.payload.partnerId)
        return {
          output,
          records,
          inputs,
          peak,
          events: runner.events.slice(),
          io: runner.io.slice()
        }
      },
      assert: async (result, runtime) => {
        expect(result.output.status).toBe('completed')
        expect(result.inputs).toHaveLength(12)
        expect(
          result.records.some(
            (record) =>
              record.entry.kind === 'tool' &&
              !record.entry.ok &&
              record.entry.error?.includes('agents[0]') &&
              record.entry.error.includes('agentId') &&
              record.entry.error.includes('name')
          )
        ).toBe(true)
        expect(result.peak).toBe(3)
        expect(result.inputs.every((input) => !input.includes('PARENT_SECRET'))).toBe(true)
        const terminal = result.records.filter(
          (record) =>
            record.entry.kind === 'annotation' &&
            record.entry.eventType === 'subagent_updated' &&
            record.entry.payload.status === 'completed'
        )
        expect(terminal).toHaveLength(12)
        expect(result.records.every((record) => record.runId === runtime.runId)).toBe(true)
        expect(
          result.records.filter(
            (record) => record.entry.kind === 'assistant' && record.entry.toolCalls.length === 0
          )
        ).toHaveLength(1)
        expect(result.events.filter((event) => event.type === 'answer_completed')).toHaveLength(1)
        expect(result.io.filter((record) => record.ownerRunId === runtime.runId)).toHaveLength(12)
        const started = result.events.filter(
          (event) =>
            event.type === 'subagent_updated' &&
            event.update.status === 'running' &&
            !event.update.action &&
            !event.update.message
        )
        expect(
          started.map((event) => (event.type === 'subagent_updated' ? event.update.name : ''))
        ).toEqual([
          '海豹',
          '水獭',
          '松鼠',
          '狐狸',
          ...Array.from({ length: 8 }, (_, index) => `飞鸟${index + 1}`)
        ])
        const firstCompletion = result.events.findIndex(
          (event) => event.type === 'subagent_updated' && event.update.status === 'completed'
        )
        expect(firstCompletion).toBeGreaterThan(0)
        const activeIds = result.events
          .slice(0, firstCompletion)
          .flatMap((event) =>
            event.type === 'subagent_updated' && event.update.status === 'running'
              ? [event.update.childRunId]
              : []
          )
        expect(new Set(activeIds).size).toBe(3)
        runtime.assertThat(
          result.records.some(
            (record) =>
              record.entry.kind === 'tool' &&
              record.entry.toolName === 'delegate_to_subagent' &&
              record.entry.content.startsWith('已将任务派发给子 agent「海豹（agentId=')
          ),
          {
            name: 'dispatch-receipt',
            message: '派发先记录回执，各子任务完成后分别记录终态。'
          }
        )
      }
    })
  })

  it('human-subagent-queue', async () => {
    await runBackendCase({
      caseId: 'human-subagent-queue',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      harnessMode: 'mock-llm',
      fixtures: [],
      runMode: 'single',
      description: '主任务交付后跨轮共享名额，排队取消、续接、失败补位和退出清理',
      execute: async (runtime) => {
        const gates = new Map(
          ['A', 'B', 'C', 'D'].map((name) => [name, Promise.withResolvers<void>()])
        )
        const started: string[] = []
        let round = 0
        let resumeId = ''
        const runner = await createChatServiceTestRunner(runtime, {
          userInput: '先处理第一批',
          llmScript: {
            'human.brain': steps(async (call) => {
              const child = call.user.match(/<用户诉求>\n(?:原任务：)?CHILD_([A-Z])/)?.[1]
              if (child) {
                started.push(child)
                if (child === 'E') throw new Error('独立任务执行失败')
                await gates.get(child)?.promise
                return complete(`完成 ${child}`)
              }
              round++
              if (round === 1) return loadSubagent()
              if (round === 2)
                return delegate(
                  ['A', 'B', 'C', 'D', 'E'].map((name) => ({ name, instruction: `CHILD_${name}` }))
                )
              if (round === 4)
                return buildToolDecision({ toolName: 'list_agent', args: {}, summary: '查看任务' })
              if (round === 5) {
                expect(call.user).toContain('queued')
                return buildToolDecision({
                  toolName: 'delegate_to_subagent',
                  args: {
                    agents: [
                      { agentId: resumeId, instruction: '继续核对' },
                      { name: 'F', instruction: 'CHILD_F' }
                    ]
                  },
                  summary: '续接并新增'
                })
              }
              return complete('已安排')
            })
          }
        })
        const { partnerId, service } = runner
        const tasks = () => service.listBackgroundTasks(partnerId)
        const queued = () => tasks().filter((task) => task.status === 'queued')
        const agents = () => runtime.storageService.subagent.list(partnerId)
        try {
          const first = await runner.submit()
          expect((await first.wait())?.status).toBe('completed')
          await expect.poll(() => started.length).toBe(3)
          expect(queued().map((task) => task.name)).toEqual(['D', 'E'])
          const waiting = queued()[0]
          resumeId = agents().find((agent) => agent.name === 'D')!.agentId
          expect(waiting.startedAt).toBeUndefined()
          expect(() =>
            runtime.storageService.subagent.enqueue(partnerId, [
              { agentId: resumeId, instruction: '重复占用' }
            ])
          ).toThrow('排队')
          expect(await service.terminateBackgroundTask({ partnerId, taskId: waiting.id })).toBe(
            true
          )
          expect(tasks().find((task) => task.id === waiting.id)).toMatchObject({
            status: 'cancelled'
          })
          expect(await runtime.storageService.chatMessageLog.list(partnerId, resumeId)).toEqual([])
          const second = await runner.submit('继续处理下一批')
          expect((await second.wait())?.status).toBe('completed')
          expect(queued().map((task) => task.name)).toEqual(['E', 'D', 'F'])
          expect(started).toHaveLength(3)
          expect(service.pendingFileChangeOwners()).toEqual(new Set([first.runId, second.runId]))
          const resumed = queued()[1]
          expect(resumed.id).not.toBe(waiting.id)
          expect(resumed.avatarSeed).toBe(resumeId)
          const stopping = service.terminateBackgroundTask({
            partnerId,
            taskId: tasks().find((task) => task.name === 'A')!.id
          })
          expect(tasks().find((task) => task.name === 'A')?.status).toBe('terminating')
          expect(queued()).toHaveLength(3)
          gates.get('A')!.resolve()
          expect(await stopping).toBe(true)
          await waitForChildUpdates(runner.events, 'failed', 1, 'E')
          await expect.poll(() => started.length).toBe(5)
          expect(started.slice(3)).toEqual(['E', 'D'])
          expect(queued().map((task) => task.name)).toEqual(['F'])
          expect(tasks().find((task) => task.id === resumed.id)?.startedAt).toBeGreaterThan(
            resumed.createdAt
          )
        } finally {
          const shutdown = service.disposeBackgroundTasks()
          gates.forEach((gate) => gate.resolve())
          await shutdown
        }
        return {
          started,
          tasks: tasks(),
          agents: agents(),
          calls: runner.io.map((record) => record.runId)
        }
      },
      assert: async (result, runtime) => {
        const waiting = result.tasks.find((task) => task.name === 'F')!
        expect(waiting.status).toBe('interrupted')
        expect(waiting.startedAt).toBeUndefined()
        expect(result.agents.find((agent) => agent.name === 'F')?.status).toBe('interrupted')
        expect(result.calls).not.toContain(waiting.id)
        expect(result.calls).not.toContain(
          result.tasks.find((task) => task.name === 'D' && task.status === 'cancelled')!.id
        )
        runtime.assertThat(!result.started.includes('F'), {
          name: 'queue-interruption',
          message: '退出时未启动排队中的子任务'
        })
      }
    })
  })

  it('human-subagent-prefix-stability', async () => {
    await runBackendCase({
      caseId: 'human-subagent-prefix-stability',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      harnessMode: 'mock-llm',
      fixtures: [],
      runMode: 'single',
      description: '子会话投影连续追加、续接前缀与公开消息标识',
      execute: async (runtime) => {
        const files = ['A', 'B'].map((suffix) =>
          path.join(runtime.workspaceRoot, `cache-note-${suffix}.txt`)
        )
        for (const file of files) await fs.writeFile(file, '固定资料：苍鹭；负责人：林可。')
        let parentCalls = 0
        const calls = new Map<string, number>()
        const runner = await createAiServiceTestRunner(runtime, {
          userInput: 'ROOT_CACHE 派发两轮独立核验并汇总',
          streamingModeOverride: 'force_stream',
          llmScript: {
            'human.brain': steps(async (call) => {
              if (!isChild(call)) {
                parentCalls += 1
                if (parentCalls === 1) return loadSubagent()
                if (parentCalls === 3) await waitForChildUpdates(runner.events, 'completed', 2)
                return parentCalls <= 3
                  ? delegate([
                      { name: '海豹', instruction: `CHILD_CACHE_A 核验 ${files[0]}` },
                      { name: '水獭', instruction: `CHILD_CACHE_B 核验 ${files[1]}` }
                    ])
                  : complete('主伙伴只整合独立结果')
              }
              const task = call.user.match(/CHILD_CACHE_[AB]/)?.[0] || ''
              const count = (calls.get(task) || 0) + 1
              calls.set(task, count)
              return count % 3 === 0
                ? complete(`PUBLIC_RESULT_${task}`)
                : buildToolDecision({
                    toolName: 'terminal_run',
                    args: { command: textReadCommand(files[task.endsWith('A') ? 0 : 1]) },
                    summary: `PUBLIC_ACTION_${task}`
                  })
            })
          }
        })
        const output = await runner.run()
        await waitForChildUpdates(runner.events, 'completed', 4)
        let parentRound = 0
        let resuming = false
        let childRound = 0
        let agentId = ''
        let stop: Promise<unknown> | undefined
        const continued = await createChatServiceTestRunner(runtime, {
          partnerId: 'prefix-resume-partner',
          userInput: 'ROOT_RESUME 派发独立核对',
          executionPermission: 'full_access',
          observeEvent: (event) => {
            if (event.type === 'subagent_updated') {
              agentId = event.update.agentId
              if (
                event.update.action?.toolName === 'terminal_run' &&
                event.update.action.status === 'running' && childRound===2 &&
                !stop
              )
                stop = continued.service.terminateBackgroundTask({
                  partnerId: continued.partnerId,
                  taskId: event.update.childRunId
                })
            }
          },
          llmScript: {
            'human.brain': steps((call) => {
              if (isChild(call)) {
                childRound += 1
                if (childRound === 1)
                  return buildToolDecision({
                    toolName: 'terminal_run',
                    args: { command: textReadCommand(files[0]) },
                    summary: '读取资料'
                  })
                if (childRound === 2)
                  return buildToolDecision({
                    toolName: 'terminal_run',
                    args: {
                      command:
                        process.platform === 'win32' ? 'Start-Sleep -Seconds 30' : 'sleep 30',
                      description: '等待检查'
                    },
                    summary: '等待检查'
                  })
                expect(call.user).toContain('负责人：林可')
                return complete('苍鹭；负责人：林可')
              }
              parentRound += 1
              if (parentRound === 1) return loadSubagent()
              if (parentRound === 2)
                return delegate([{ name: '海豹', instruction: `CHILD_RESUME 核对 ${files[0]}` }])
              if (!resuming) return complete('等待独立核对')
              if (parentRound === 4)
                return buildToolDecision({
                  toolName: 'list_agent',
                  args: {},
                  summary: '查看未完成任务'
                })
              if (parentRound === 5)
                return buildToolDecision({
                  toolName: 'delegate_to_subagent',
                  args: { agents: [{ agentId, instruction: 'CHILD_RESUME 继续核对并交付' }] },
                  summary: '继续核对'
                })
              return complete('核对交付完成')
            })
          }
        })
        const interrupted = await continued.submit()
        expect((await interrupted.wait())?.status).toBe('completed')
        await expect.poll(() => Boolean(stop)).toBe(true)
        await stop
        const retained = runtime.storageService.subagent.list(continued.partnerId)
        expect(retained).toHaveLength(1)
        expect(retained[0]).toMatchObject({
          agentId,
          task: `CHILD_RESUME 核对 ${files[0]}`,
          status: 'cancelled'
        })
        runtime.storageService.sqlite.close()
        runtime.storageService.sqlite.initialize()
        await continued.service.failInterruptedRuns()
        resuming = true
        parentRound = 3
        const resumed = await continued.submit('ROOT_CONTINUE 继续未完成的独立核对')
        expect((await resumed.wait())?.status).toBe('completed')
        await waitForChildUpdates(continued.events, 'completed', 1)
        const childIo = continued.io.filter(
          (record) => record.agentId === agentId && record.caller === 'human.brain'
        )
        const executionIds = [...new Set(childIo.map((record) => record.runId))]
        expect(executionIds).toHaveLength(2)
        const stoppedUpdates = continued.events.filter(
          (event): event is Extract<AiRunEvent, { type: 'subagent_updated' }> =>
            event.type === 'subagent_updated' && event.update.childRunId === executionIds[0]
        )
        const cancelledIndex = stoppedUpdates.findIndex(
          (event) => event.update.status === 'cancelled'
        )
        expect(cancelledIndex).toBeGreaterThanOrEqual(0)
        expect(
          stoppedUpdates
            .slice(cancelledIndex + 1)
            .every((event) => event.update.status === 'cancelled')
        ).toBe(true)
        const lastBefore = childIo
          .filter((record) => record.runId === executionIds[0] && record.status === 'completed')
          .at(-1)
        const firstAfter = childIo.find((record) => record.runId === executionIds[1])
        const resumePrefix = collectBrainPrefixCacheReuse({
          previousLastBrain: lastBefore,
          nextFirstBrain: firstAfter
        })
        expect(resumePrefix.prefixPreserved, JSON.stringify(resumePrefix.requestWireDiff)).toBe(
          true
        )
        expect(firstAfter?.user).toContain('负责人：林可')
        expect(runtime.storageService.subagent.list(continued.partnerId)).toEqual([])
        expect(
          await runtime.storageService.chatMessageLog.list(continued.partnerId, agentId)
        ).toEqual([])
        return { output, io: runner.io, events: runner.events }
      },
      assert: async (result, runtime) => {
        expect(result.output.status).toBe('completed')
        const brain = result.io.filter((record) => record.caller === 'human.brain')
        const root = brain.filter((record) => !record.ownerRunId)
        const children = [
          ...new Set(brain.filter((record) => record.ownerRunId).map((record) => record.runId))
        ]
        expect(root).toHaveLength(4)
        expect(children).toHaveLength(4)
        const firstCalls = children.map((id) => brain.find((record) => record.runId === id)!)
        for (const first of firstCalls) {
          expect(first.system).toBe(firstCalls[0].system)
          expect(first.requestWire?.toolsHash).toBe(firstCalls[0].requestWire?.toolsHash)
          expect(first.requestWire?.messages).toHaveLength(2)
          expect(first.user).not.toContain('PUBLIC_RESULT_')
          expect(first.user).not.toContain('PUBLIC_ACTION_')
        }
        for (const runId of [runtime.runId, ...children]) {
          const records = brain.filter((record) => record.runId === runId)
          // 主伙伴多一轮 load_toolset；子任务仍为三轮（读、写入、交付）。
          expect(records).toHaveLength(runId === runtime.runId ? 4 : 3)
          // 主伙伴首轮后加载子 Agent 工具组，工具清单在第二轮变化；从加载完成起校验前缀。
          for (let index = runId === runtime.runId ? 2 : 1; index < records.length; index += 1) {
            const reuse = collectBrainPrefixCacheReuse({
              previousLastBrain: records[index - 1],
              nextFirstBrain: records[index]
            })
            expect(reuse.prefixPreserved, JSON.stringify(reuse.requestWireDiff)).toBe(true)
          }
        }
        expect(root.some((record) => record.user.includes('PUBLIC_ACTION_'))).toBe(false)
        for (const childRunId of children) {
          const snapshots = result.events.filter(
            (event) =>
              event.type === 'subagent_updated' &&
              event.update.childRunId === childRunId &&
              event.update.message !== undefined
          )
          expect(snapshots).toHaveLength(3)
          expect(new Set(snapshots.map((event) => event.update.messageId)).size).toBe(3)
          expect(snapshots[0].update.message).toBe(snapshots[1].update.message)
          expect(snapshots[0].update.messageId).not.toBe(snapshots[1].update.messageId)
        }
        runtime.assertThat(true, {
          name: 'subagent-prefix-stable',
          message: '主子真实消息前缀保留，新实例不继承旧子历史；mock 不伪造服务端缓存'
        })
      }
    })
  })

  it('human-subagent-file-cancellation', async () => {
    await runBackendCase({
      caseId: 'human-subagent-file-cancellation',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      harnessMode: 'mock-llm',
      fixtures: ['tests/fixtures/workspace/sample-edit.docx'],
      runMode: 'single',
      description: '文件统一基线与取消后保留修改',
      execute: async (runtime) => {
        const file = path.join(runtime.workspaceRoot, 'handoff.txt')
        await fs.writeFile(file, 'first baseline\nprotected\n')
        const docx = runtime.getFixtureWorkspacePath('tests/fixtures/workspace/sample-edit.docx')
        const docxBefore = await fs.readFile(docx)
        const word = (command: string) =>
          buildToolDecision({
            toolName: 'terminal_run',
            args: { command, workdir: path.dirname(docx), maxWaitSeconds: 30 },
            summary: '处理 Word 文件'
          })
        const controller = new AbortController()
        let parentCall = 0
        const childCalls = new Map<string, number>()
        const runner = await createAiServiceTestRunner(runtime, {
          userInput: '两次独立修改后等待取消',
          abortSignal: controller.signal,
          llmScript: {
            'human.brain': steps(async (call) => {
              if (!isChild(call)) {
                const parentStep = ++parentCall
                if (parentStep === 1) return loadSubagent()
                if (parentStep === 2) return word('ncurator-word api Document.find')
                if (parentStep === 3) return word('ncurator-word inspect sample-edit.docx')
                if (parentStep === 4)
                  return buildToolDecision({
                    toolName: 'terminal_run',
                    args: { command: textReadCommand(file) },
                    summary: '主伙伴先读文本'
                  })
                const phase = parentStep - 4
                if (phase === 2 || phase === 3) {
                  await waitForChildUpdates(runner.events, 'completed', phase - 1)
                }
                if (phase > 3) {
                  await waitForChildUpdates(runner.events, 'cancelled', 3)
                  return complete('终止')
                }
                return delegate(
                  phase === 3
                    ? [
                        { name: '海豹3', instruction: `PHASE_3 等待取消 ${file}` },
                        { name: '水獭3', instruction: `PHASE_3 等待取消 ${file}` },
                        { name: '狐狸3', instruction: 'PHASE_3 等待取消' }
                      ]
                    : [{ name: `海豹${phase}`, instruction: `PHASE_${phase} 修改 ${file}` }]
                )
              }
              const phase = call.user.match(/PHASE_(\d)/)?.[1] || '1'
              const count = (childCalls.get(phase) || 0) + 1
              childCalls.set(phase, count)
              if (phase === '3') {
                controller.abort()
                return complete('等待取消')
              }
              if (count === 2) return word('ncurator-word api TextRange.replace')
              if (count === 3) return word('ncurator-word inspect sample-edit.docx')
              if (count === 4) {
                const before = phase === '1' ? 'Hello from fixture' : 'Intermediate docx'
                const after = phase === '1' ? 'Intermediate docx' : 'Final docx'
                return word(
                  `ncurator-word run -e "import {Document} from '@ncurator/word';const doc=await Document.open('sample-edit.docx');doc.find('${before}').one().replace('${after}');await doc.save()"`
                )
              }
              if (count === 5)
                return buildToolDecision({
                  toolName: 'terminal_run',
                  args: { command: 'pwd', description: '确认子终端工作区' },
                  summary: '子终端'
                })
              return count === 1
                ? buildToolDecision({
                    toolName: 'file_edit',
                    args: {
                      sourcePath: file,
                      edits: [
                        {
                          oldText: phase === '1' ? 'first baseline' : 'second version',
                          newText: phase === '1' ? 'second version' : 'last version'
                        }
                      ]
                    },
                    summary: '修改文本'
                  })
                : complete('修改完成')
            })
          }
        })
        const output = await runner.run()
        await waitForChildUpdates(runner.events, 'cancelled', 3)
        const changes = (
          await runtime.storageService.aiFileChange.listRecords({ runId: runtime.runId })
        ).items
        const persisted = await fs.readFile(file, 'utf8')
        const files = new AiFileChangeService(runtime.storageService.aiFileChange)
        const editedDocx = (await mammoth.extractRawText({ path: docx })).value
        const docxChange = changes.find((change) => change.path === docx)
        const previewDocument = docxChange?.previewPath
          ? await readReviewPart(await fs.readFile(docxChange.previewPath))
          : undefined
        const preview = previewDocument
          ? [...storyText(previewDocument, false), ...storyText(previewDocument, true)].join('\n')
          : ''
        const textChange = changes.find((change) => change.path === file)
        const docxReverted = docxChange
          ? await files.revertRecord({ changeId: docxChange.id })
          : undefined
        const reverted = textChange
          ? await files.revertRecord({ changeId: textChange.id })
          : undefined
        return {
          output,
          changes,
          editedDocx,
          preview,
          docxReverted,
          docxRestored: (await fs.readFile(docx)).equals(docxBefore),
          persisted,
          reverted,
          restored: await fs.readFile(file, 'utf8'),
          events: runner.events.slice(),
          io: runner.io.slice()
        }
      },
      assert: async (result, runtime) => {
        expect(result.output.status).toBe('cancelled')
        expect(result.changes).toHaveLength(2)
        expect(result.changes.every((change) => change.runId === runtime.runId)).toBe(true)
        expect(result.editedDocx).toContain('Final docx')
        expect(result.preview).toContain('Hello from fixture')
        expect(result.preview).toContain('Final docx')
        expect(result.preview).not.toContain('Intermediate docx')
        expect(result.docxReverted?.success).toBe(true)
        expect(result.docxRestored).toBe(true)
        expect(result.persisted).toBe('last version\nprotected\n')
        expect(result.reverted?.success).toBe(true)
        expect(result.restored).toBe('first baseline\nprotected\n')
        const cancelled = result.events.filter(
          (event) => event.type === 'subagent_updated' && event.update.status === 'cancelled'
        )
        expect(cancelled).toHaveLength(3)
        expect(new Set(cancelled.map((event) => event.update.childRunId)).size).toBe(3)
        for (const event of result.events)
          if (event.type === 'subagent_updated') {
            // No idle or running child terminal session may survive disposal.
            expect(
              terminalSessionManager.list({ chatSessionId: event.update.childRunId })
            ).toHaveLength(0)
          }
        runtime.assertThat(true, {
          name: 'parent-owned-revert',
          message: '子任务销毁后主 run 保留唯一文件记录并能回到首次基线'
        })
      }
    })
  })

  it('human-subagent-transcript-recovery', async () => {
    await runBackendCase({
      caseId: 'human-subagent-transcript-recovery',
      domain: 'ai',
      suite: 'human',
      groups: ['mock-llm'],
      harnessMode: 'mock-llm',
      fixtures: [],
      runMode: 'single',
      description: '持久子会话压缩投影与真实 SQLite 中断恢复',
      execute: async (runtime) => {
        const runner = await createAiServiceTestRunner(runtime, {
          userInput: '继续中断任务',
          llmScript: {
            'human.brain': [{ output: complete('读取已完成反馈后继续') }],
            'human.context_compaction': [{ text: 'COMPACT_CHILD' }, { text: 'COMPACT_CHILD' }]
          }
        })
        const agents = [
          { name: '海豹', instruction: '独立任务 A' },
          { name: '水獭', instruction: '独立任务 B' }
        ]
        const update: SubagentUpdate = {
          agentId: 'historical-a',
          toolCallId: 'dispatch-1',
          childRunId: 'child-a',
          name: agents[0].name,
          task: agents[0].instruction,
          status: 'completed',
          result: 'VERIFIED_A'
        }
        const entries: ChatMessageLogEntry[] = [
          {
            kind: 'assistant',
            content: '派发',
            toolCalls: [{ id: 'dispatch-1', name: 'delegate_to_subagent', args: { agents } }]
          },
          { kind: 'annotation', eventType: 'subagent_updated', payload: update },
          {
            kind: 'annotation',
            eventType: 'subagent_updated',
            payload: {
              agentId: 'historical-b',
              toolCallId: 'dispatch-1',
              childRunId: 'child-b',
              name: agents[1].name,
              task: agents[1].instruction,
              status: 'running'
            }
          }
        ]
        await runtime.storageService.chatMessageLog.appendBatch({
          partnerId: runner.payload.partnerId,
          runId: 'interrupted-run',
          entries
        })
        const before = await runtime.storageService.chatMessageLog.list(runner.payload.partnerId)
        const repaired = repairInterruptedToolCalls(messagesFromLogEntries(entries), before)
        const resumedRepair = repairInterruptedToolCalls(
          messagesFromLogEntries([
            {
              kind: 'assistant',
              content: '',
              toolCalls: [
                {
                  id: 'dispatch-1',
                  name: 'delegate_to_subagent',
                  args: {
                    agents: [
                      { agentId: 'historical-a', instruction: '续接交付' },
                      { agentId: 'historical-b', instruction: '继续' }
                    ]
                  }
                }
              ]
            }
          ]),
          before
        )
        expect(resumedRepair.map((message) => String(message.content)).join('\n')).toContain(
          'VERIFIED_A'
        )
        expect(resumedRepair.map((message) => String(message.content)).join('\n')).toContain(
          'historical-b'
        )
        const childInfo = runtime.storageService.subagent.enqueue(runner.payload.partnerId, [
          { name: '海豹', instruction: '独立任务继续' }
        ])[0]
        const memory = createSqliteTranscript(
          runtime.storageService.chatMessageLog,
          { partnerId: runner.payload.partnerId, subagentId: childInfo.agentId },
          'child-memory'
        )
        await memory.append([
          {
            kind: 'user',
            input: 'old',
            content: 'OLD_CONTEXT '.repeat(4000),
            context: { selectedReferences: [], attachments: [] }
          },
          { kind: 'assistant', content: '历史任务已结束', toolCalls: [] },
          {
            kind: 'user',
            input: 'next',
            content: '独立任务继续',
            context: { selectedReferences: [], attachments: [] }
          },
          { kind: 'assistant', content: 'KEPT_TAIL', toolCalls: [] }
        ])
        const childCtx = createAiRunContext(
          {
            ...runner.payload,
            runId: 'child-memory',
            subagentId: childInfo.agentId,
            ownerRunId: runtime.runId,
            parentToolCallId: 'compact-parent'
          },
          {
            ...runner.deps,
            humanRuntimeOverrides: { modelContextWindowTokens: 4000 },
            sendEvent: (event) => runtime.eventCollector.add(event)
          }
        )
        await createContextCompactionNode({ ctx: childCtx, cache: createHumanRuntimeCache() })(
          createInitialHumanState({ taskId: 'child-memory', userInput: '独立任务继续' })
        )
        const projection = projectMessageLogRecords(await memory.load())
        runtime.storageService.sqlite.close()
        runtime.storageService.sqlite.initialize()
        runtime.storageService.subagent.interruptActive()
        const reloaded = projectMessageLogRecords(
          await runtime.storageService.chatMessageLog.list(
            runner.payload.partnerId,
            childInfo.agentId
          )
        )
        expect(reloaded).toEqual(projection)
        runtime.storageService.subagent.publish(
          runtime.storageService.chatMessageLog,
          runner.payload.partnerId,
          'compact-parent',
          {
            ...childInfo,
            childRunId: 'child-memory',
            toolCallId: 'compact-parent',
            status: 'completed',
            result: 'COMPACT_CHILD'
          }
        )
        const output = await runner.run()
        const after = await runtime.storageService.chatMessageLog.list(runner.payload.partnerId)
        let unstartedAgentId = ''
        let unstartedParentRound = 0
        const unstartedRunner = await createChatServiceTestRunner(runtime, {
          partnerId: 'unstarted-resume-partner',
          userInput: 'ROOT_UNSTARTED_RESUME 继续未开始的子任务',
          llmScript: {
            'human.brain': steps((call) => {
              if (call.user.includes('原任务：CHILD_UNSTARTED_ORIGINAL')) {
                expect(call.user).toContain('本次任务：CHILD_UNSTARTED_CONTINUE')
                return complete('未开始的任务已交付')
              }
              if (++unstartedParentRound === 1) return loadSubagent()
              if (unstartedParentRound === 2)
                return buildToolDecision({
                  toolName: 'delegate_to_subagent',
                  args: {
                    agents: [{ agentId: unstartedAgentId, instruction: 'CHILD_UNSTARTED_CONTINUE' }]
                  },
                  summary: '继续未开始的任务'
                })
              return complete('主任务交付完成')
            })
          }
        })
        const { partnerId } = unstartedRunner
        const [queued] = runtime.storageService.subagent.enqueue(partnerId, [
          { name: '海豹', instruction: 'CHILD_UNSTARTED_ORIGINAL' }
        ])
        unstartedAgentId = queued.agentId
        runtime.storageService.aiRun.saveBackgroundTask({
          id: 'unstarted-child',
          partnerId,
          runId: 'unstarted-owner',
          ownerRunId: 'unstarted-owner',
          kind: 'subagent',
          name: queued.name,
          status: 'queued',
          createdAt: Date.now(),
          messages: [{ id: 'unstarted-child', kind: 'request', text: queued.task }]
        })
        runtime.storageService.sqlite.close()
        runtime.storageService.sqlite.initialize()
        await unstartedRunner.service.failInterruptedRuns()
        expect(runtime.storageService.subagent.list(partnerId)).toEqual([
          { ...queued, status: 'interrupted' }
        ])
        expect(
          runtime.storageService.aiRun.getBackgroundTask(partnerId, 'unstarted-child')
        ).toMatchObject({ status: 'interrupted', finishedAt: expect.any(Number) })
        expect(unstartedRunner.io).toHaveLength(0)
        const unstartedResume = await unstartedRunner.submit()
        expect((await unstartedResume.wait())?.status).toBe('completed')
        await waitForChildUpdates(unstartedRunner.events, 'completed', 1)
        await unstartedRunner.service.disposeBackgroundTasks()
        expect(
          unstartedRunner.io.filter((record) => record.agentId === unstartedAgentId)
        ).toHaveLength(1)
        expect(runtime.storageService.subagent.list(unstartedRunner.partnerId)).toEqual([])
        return {
          output,
          repaired: repaired.map((message) => String(message.content)),
          projection,
          empty: (await memory.load()).length,
          before,
          after,
          io: runner.io.slice()
        }
      },
      assert: async (result, runtime) => {
        expect(result.output.status).toBe('completed')
        expect(result.repaired.join('\n')).toContain('VERIFIED_A')
        expect(result.repaired.join('\n')).toContain('执行被中断，未收到完整结果')
        expect(result.projection.historyFloorSeq).toBeGreaterThan(0)
        expect(result.projection.compactionCheckpoint?.summary).toContain('COMPACT_CHILD')
        expect(
          result.after.some(
            (record) =>
              record.entry.kind === 'annotation' &&
              record.entry.eventType === 'compaction_checkpoint'
          )
        ).toBe(false)
        expect(result.empty).toBe(0)
        expect(
          result.after.some(
            (record) =>
              record.entry.kind === 'tool' && record.entry.toolName === 'delegate_to_subagent'
          )
        ).toBe(false)
        expect(result.io.find((record) => record.runId === runtime.runId)?.user).toContain(
          'VERIFIED_A'
        )
        runtime.assertThat(true, {
          name: 'recover-without-resurrection',
          message: '修复仅用于模型投影，保留完成事实，不写虚构 tool 结果、不重启子实例'
        })
      }
    })
  })
})
