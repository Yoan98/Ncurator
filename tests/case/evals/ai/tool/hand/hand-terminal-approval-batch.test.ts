import { textReadCommand } from '../../../../../harness/backend/aiToolHarness'
import fs from 'node:fs/promises'
import path from 'node:path'
import { ToolMessage } from '@langchain/core/messages'
import { describe, it } from 'vitest'
import { createHumanTestRunner } from '../../../../../harness/backend/humanHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  buildCompleteTaskDecision,
  buildLoadToolsetsDecision,
  collectTerminalReviewCommandIds,
  filterAiRunEventsByType
} from '../../testUtils'

describe('ai tool hand backend', () => {
  it('hand-terminal-review-mixed-rejection', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-review-mixed-rejection',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: '混合调用中单项被审核模型拒绝，整组不执行，主模型收到每项独立反馈。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const sourcePath = path.join(runtime.workspaceRoot, 'note.txt')
        await fs.writeFile(sourcePath, '原文')
        const calls = [
          { toolName: 'terminal_run', args: { command: textReadCommand(sourcePath) } },
          ...['approved', 'blocked', 'pending'].map((dir) => ({
            toolName: 'terminal_run',
            args: { command: 'mkdir ' + dir, workdir: runtime.workspaceRoot }
          }))
        ]
        const decisions = ['auto_approve', 'reject', 'needs_human_review']
        const reasons = ['已授权创建。', '超出指定目录范围。', '需要确认范围。']
        let received: { id: string; content: string }[] = []
        const runner = createHumanTestRunner(runtime, {
          approvalPolicy: 'deny-all',
          chatToolsWrapper: (chat) => async (request) => {
            if (request.caller === 'human.brain') {
              received = request.messages.flatMap((message) =>
                message instanceof ToolMessage
                  ? [{ id: message.tool_call_id, content: String(message.content) }]
                  : []
              )
            }
            return chat(request)
          },
          structuredOutputScript: {
            'human.terminal_review': [
              ({ user }) => ({
                decisions: collectTerminalReviewCommandIds(user)
                  .map((commandId, index) => ({
                    commandId,
                    decision: decisions[index],
                    reason: reasons[index]
                  }))
                  .reverse()
              })
            ],
            'human.brain': [
              {
                output: buildLoadToolsetsDecision({
                  toolsetNames: ['text-file'],
                  summary: '加载文本工具'
                })
              },
              {
                output: {
                  thought: { next: '读取文件并创建目录' },
                  nextAction: { action: 'hand', calls }
                }
              },
              { output: buildCompleteTaskDecision({ summary: '本批操作未执行。' }) }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '读取 note.txt，只创建 approved 目录。'
        })
        const ids = (await runner.ctx.loadMessageLog()).flatMap(({ entry }) =>
          entry.kind === 'assistant' && entry.toolCalls.length === calls.length
            ? entry.toolCalls.map((call) => call.id)
            : []
        )
        return {
          output,
          ids,
          received: received.filter((item) => ids.includes(item.id)),
          files: await fs.readdir(runtime.workspaceRoot),
          events: runtime.eventCollector.snapshot()
        }
      },
      assert: async (result, runtime) => {
        const skipped = '同批次有操作未获批准，此工具调用未执行。'
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.files.join(',') === 'note.txt' &&
            filterAiRunEventsByType(result.events, 'approval_batch_required').length === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_step_started').length === 0 &&
            result.ids.length === 4 &&
            result.received.length === 4 &&
            result.received.every(
              (item, index) =>
                item.id === result.ids[index] &&
                (index === 2
                  ? item.content.includes('审核模型已拒绝') &&
                    item.content.includes('超出指定目录范围。')
                  : item.content === skipped)
            ),
          {
            name: 'mixed-tools-receive-individual-rejection-feedback',
            message: '被拒绝项单独说明原因，其余调用保留同批未执行反馈，工具编号顺序不变。',
            data: { ids: result.ids, received: result.received, files: result.files }
          }
        )
      }
    })
  })

  it('hand-terminal-approval-batch', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-approval-batch',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: '验证 hand 会对 calls 中需审批 terminal 做批量预检，并在整批未全同意时 0 执行。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const blockedDir = path.join(runtime.workspaceRoot, 'blocked-dir')
        const allowedNote = path.join(runtime.workspaceRoot, 'allowed.txt')
        await fs.writeFile(allowedNote, 'seed\n')

        const runner = createHumanTestRunner(runtime, {
          approvalPolicy: (request) => ({
            accepted: true,
            decisions: request.items.map((item) => ({
              itemId: item.itemId,
              action: 'guide' as const,
              message: '先不要创建目录，先解释风险并给我备选方案'
            }))
          }),
          structuredOutputScript: {
            'human.terminal_review': [
              ({ user }) => ({
                decisions: collectTerminalReviewCommandIds(user)
                  .map((commandId, index) => ({
                    commandId,
                    decision: index === 0 ? 'auto_approve' : 'needs_human_review',
                    reason:
                      index === 0
                        ? '该操作范围明确且符合用户诉求。'
                        : '该操作影响范围需要人工确认。'
                  }))
                  .reverse()
              })
            ],
            'human.brain': [
              {
                output: {
                  thought: {
                    next: '先批量执行两个需要审批的 terminal 命令'
                  },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      {
                        toolName: 'terminal_run',
                        args: {
                          command: 'cp allowed.txt allowed-copy.txt',
                          description: '复制测试文件，用于验证多命令审批批次的原子阻断。'
                        }
                      },
                      {
                        toolName: 'terminal_run',
                        args: {
                          command: 'mkdir blocked-dir',
                          description: '创建测试目录，用于验证审批未全部通过时整批不执行。'
                        }
                      }
                    ]
                  }
                }
              },
              {
                output: buildCompleteTaskDecision({
                  summary: '审批批次已阻断执行。',
                  deliveryMarkdown:
                    '# Approval Batch Blocked\n\n本轮审批未全部同意，相关命令未执行。'
                })
              }
            ]
          }
        })

        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '请连续执行两个需要审批的终端命令。'
        })

        return {
          output,
          blockedDirExists: await fs
            .access(blockedDir)
            .then(() => true)
            .catch(() => false),
          copiedFileExists: await fs
            .access(path.join(runtime.workspaceRoot, 'allowed-copy.txt'))
            .then(() => true)
            .catch(() => false),
          events: runtime.eventCollector.snapshot()
        }
      },
      assert: async (result, runtime) => {
        const approvalRequiredEvents = filterAiRunEventsByType(
          result.events,
          'approval_batch_required'
        )
        const approvalDecisionEvents = filterAiRunEventsByType(
          result.events,
          'approval_batch_decision'
        )
        const terminalStepStartedEvents = filterAiRunEventsByType(
          result.events,
          'terminal_step_started'
        )
        const terminalStepResultEvents = filterAiRunEventsByType(
          result.events,
          'terminal_step_result'
        )
        const reviewStartedEvents = filterAiRunEventsByType(
          result.events,
          'terminal_review_started'
        )
        const reviewResolvedEvents = filterAiRunEventsByType(
          result.events,
          'terminal_review_resolved'
        )
        const reviewBlockedEvents = filterAiRunEventsByType(
          result.events,
          'terminal_review_blocked'
        )

        runtime.assertThat(
          result.output.status === 'completed' &&
            approvalRequiredEvents.length === 1 &&
            approvalRequiredEvents[0].items.length === 1 &&
            approvalDecisionEvents.length === 1 &&
            terminalStepStartedEvents.length === 0 &&
            terminalStepResultEvents.length === 0 &&
            reviewStartedEvents.length === 1 &&
            reviewResolvedEvents.length === 1 &&
            reviewStartedEvents[0].reviewId === reviewResolvedEvents[0].reviewId &&
            reviewStartedEvents[0].commands.length === 2 &&
            reviewResolvedEvents[0].decisions.length === 2 &&
            reviewResolvedEvents[0].decisions[0].commandId ===
              reviewStartedEvents[0].commands[0].commandId &&
            reviewResolvedEvents[0].decisions[0].decision === 'auto_approve' &&
            approvalRequiredEvents[0].items[0].itemId ===
              reviewStartedEvents[0].commands[1].commandId &&
            approvalRequiredEvents[0].items[0].command === 'mkdir blocked-dir' &&
            approvalRequiredEvents[0].items[0].description ===
              '创建测试目录，用于验证审批未全部通过时整批不执行。' &&
            reviewBlockedEvents.length === 1 &&
            reviewBlockedEvents[0].toolCallIds.length === 2 &&
            reviewBlockedEvents[0].toolCallIds.every((id) =>
              reviewStartedEvents[0].commands.some((command) => command.commandId === id)
            ) &&
            result.blockedDirExists === false &&
            result.copiedFileExists === false,
          {
            name: 'terminal-approval-batch-blocks-before-execution',
            message:
              'calls 中需审批 terminal 应先整批审核；只要未全部同意，本批 0 执行并回到 brain 重新决策。',
            data: {
              approvalRequiredEvents,
              approvalDecisionEvents,
              terminalStepStartedEvents,
              terminalStepResultEvents
            }
          }
        )
      }
    })
  })
})
