import { terminalSessionManager } from '../../../../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import fs from 'node:fs/promises'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import { createHumanTestRunner } from '../../../../../harness/backend/humanHarness'
import { runBackendCase } from '../../../../../harness/backend/run-backend-case'
import {
  buildCompleteTaskDecision,
  buildToolDecision,
  collectTerminalReviewCommandIds,
  filterAiRunEventsByType
} from '../../testUtils'

const isWindows = process.platform === 'win32'

const createDirectoryCommand = (directory: string): string =>
  isWindows ? `New-Item -ItemType Directory -Path "${directory}"` : `mkdir "${directory}"`

const complete = buildCompleteTaskDecision({
  summary: '终端审核流程结束。',
  deliveryMarkdown: '终端审核流程结束。'
})

describe('ai tool hand terminal review', () => {
  it('hand-terminal-ai-review-query', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-ai-review-query',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: '审核模式下查询本地目录和搜索文本直接执行。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const query = isWindows
          ? 'Get-ChildItem -Name 2>$null | Select-Object -First 5'
          : 'ls -la 2>/dev/null | head -5'
        const runner = createHumanTestRunner(runtime, {
          approvalPolicy: 'deny-all',
          structuredOutputScript: {
            'human.brain': [
              {
                output: {
                  thought: { next: '查看文件' },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      {
                        toolName: 'terminal_run',
                        args: { command: query, description: '查看文件' }
                      }
                    ]
                  }
                }
              },
              { output: complete }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '看看本地有什么文件。'
        })
        const records = await runner.ctx.loadMessageLog()
        return {
          output,
          reviewCount: records.filter(
            (record) =>
              record.entry.kind === 'annotation' &&
              (record.entry.eventType === 'terminal_review_started' ||
                record.entry.eventType === 'terminal_review_resolved')
          ).length,
          events: runtime.eventCollector.snapshot()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.reviewCount === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_review_started').length === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_review_resolved').length === 0 &&
            filterAiRunEventsByType(result.events, 'approval_batch_required').length === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_step_started').length === 1,
          {
            name: 'terminal-query-bypasses-review',
            message: '普通目录查询不应触发 AI 或人工审核。',
            data: { status: result.output.status, reviewCount: result.reviewCount }
          }
        )
      }
    })
  })

  it('hand-terminal-ai-review-auto-approve', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-ai-review-auto-approve',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: '用户明确授权的写入经 AI 审核后直接执行，不产生人工审批。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const target = path.join(runtime.workspaceRoot, 'ai-approved-dir')
        const command = createDirectoryCommand(target)
        const description = '仅供人工审批展示的目录创建说明'
        const reviewRequests: string[] = []
        const runner = createHumanTestRunner(runtime, {
          approvalPolicy: 'deny-all',
          structuredOutputScript: {
            'human.terminal_review': [
              ({ user }) => {
                reviewRequests.push(user)
                return { invalid: true }
              },
              ({ user }) => {
                reviewRequests.push(user)
                return {
                  decisions: collectTerminalReviewCommandIds(user).map((commandId) => ({
                    commandId,
                    decision: 'auto_approve',
                    reason: '用户授权创建指定目录，操作范围清楚。'
                  }))
                }
              }
            ],
            'human.brain': [
              {
                output: {
                  thought: { next: '创建用户指定目录' },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      {
                        toolName: 'terminal_run',
                        args: { command, description, workdir: runtime.workspaceRoot }
                      }
                    ]
                  }
                }
              },
              { output: complete }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '请创建 ai-approved-dir 目录。'
        })
        const records = await runner.ctx.loadMessageLog()
        const reviewStarted = records.filter(
          (record) =>
            record.entry.kind === 'annotation' &&
            record.entry.eventType === 'terminal_review_started'
        )
        const reviewResolved = records.filter(
          (record) =>
            record.entry.kind === 'annotation' &&
            record.entry.eventType === 'terminal_review_resolved'
        )
        const reviewDecisions = records.flatMap((record) => {
          const { entry } = record
          return entry.kind === 'annotation' && entry.eventType === 'terminal_review_resolved'
            ? entry.payload.decisions
            : []
        })
        return {
          output,
          command,
          description,
          explanationRecorded: records.some(
            ({ entry }) =>
              entry.kind === 'assistant' &&
              entry.toolCalls.some(
                ({ args }) => 'description' in args && args.description === description
              )
          ),
          exists: await fs
            .stat(target)
            .then(() => true)
            .catch(() => false),
          reviewRequests,
          reviewDecisions,
          reviewStarted,
          reviewResolved,
          reviews: records
            .map((record) => record.entry)
            .filter(
              (entry) =>
                entry.kind === 'annotation' && entry.eventType === 'terminal_review_resolved'
            ),
          events: runtime.eventCollector.snapshot()
        }
      },
      assert: async (result, runtime) => {
        const reviewStartedEvents = filterAiRunEventsByType(
          result.events,
          'terminal_review_started'
        )
        const reviewResolvedEvents = filterAiRunEventsByType(
          result.events,
          'terminal_review_resolved'
        )
        const toolStartedEvents = filterAiRunEventsByType(result.events, 'tool_call_started')
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.exists &&
            result.reviewRequests.length === 2 &&
            result.reviewRequests[0].includes('请创建 ai-approved-dir 目录') &&
            result.reviewRequests[0].includes('命令 ID：') &&
            result.reviewRequests.every((request) => !request.includes(result.description)) &&
            result.explanationRecorded &&
            result.reviewRequests[0].includes(result.command) &&
            result.reviewRequests[0].includes(JSON.stringify(runtime.workspaceRoot)) &&
            result.reviewRequests[0].includes(`用户默认工作区目录：\n- ${runtime.workspaceRoot}`) &&
            result.reviewRequests[0].includes('终端默认启动目录：') &&
            !result.reviewRequests[0].includes('执行目录：') &&
            (result.reviewRequests[0].includes('平台：Windows') ||
              result.reviewRequests[0].includes('平台：macOS')) &&
            !result.reviewRequests[0].startsWith('{') &&
            !result.reviewRequests[0].includes('<user_request>') &&
            !result.reviewRequests[0].includes('macOS / zsh') &&
            !result.reviewRequests[0].includes('Windows / PowerShell') &&
            !result.reviewRequests[0].includes('基础命中：') &&
            result.reviewRequests[1].includes('上一次响应未通过输出格式或字段校验') &&
            result.reviewDecisions.length === 1 &&
            result.reviewDecisions[0].decision === 'auto_approve' &&
            result.reviewDecisions[0].reason === '用户授权创建指定目录，操作范围清楚。' &&
            result.reviews.length === 1 &&
            result.reviewStarted.length === 1 &&
            result.reviewResolved.length === 1 &&
            result.reviewStarted[0].seq < result.reviewResolved[0].seq &&
            result.reviewStarted[0].entry.kind === 'annotation' &&
            result.reviewStarted[0].entry.eventType === 'terminal_review_started' &&
            result.reviewResolved[0].entry.kind === 'annotation' &&
            result.reviewResolved[0].entry.eventType === 'terminal_review_resolved' &&
            result.reviewStarted[0].entry.payload.commandIds.join(',') ===
              result.reviewResolved[0].entry.payload.decisions
                .map((item) => item.commandId)
                .join(',') &&
            reviewStartedEvents.length === 1 &&
            reviewResolvedEvents.length === 1 &&
            reviewStartedEvents[0].reviewId === reviewResolvedEvents[0].reviewId &&
            reviewStartedEvents[0].commands[0]?.commandId === toolStartedEvents[0]?.toolCallId &&
            filterAiRunEventsByType(result.events, 'approval_batch_required').length === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_step_started').length === 1,
          {
            name: 'terminal-ai-review-auto-approves',
            message: 'AI 明确通过后应直接执行并记录结论。',
            data: {
              status: result.output.status,
              exists: result.exists,
              requests: result.reviewRequests,
              decisions: result.reviewDecisions
            }
          }
        )
      }
    })
  })

  it('hand-terminal-stdin-review', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-stdin-review',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: '验证跨轮输入逐次审核，连续拒绝逐条反馈，调整后只发送本次获批的输入。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const requests: string[] = []
        const target = path.join(runtime.workspaceRoot, 'never-created')
        const blocked = createDirectoryCommand(target) + '\r'
        const accepted = isWindows ? "  'OK'+(2+3); exit 0\n" : '  echo OK$((2+3)); exit 0\r'
        let terminalId = ''
        const send = (chars: string, readEndPosition?: number) => () =>
          buildToolDecision({
            toolName: 'terminal_write_stdin',
            args: {
              terminalId,
              chars,
              maxWaitSeconds: 5,
              ...(readEndPosition === undefined ? {} : { readEndPosition })
            },
            summary: '向已打开的终端发送输入'
          })
        const decide =
          (decision: 'reject' | 'auto_approve', reason: string) =>
          ({ user }: { user: string }) => {
            requests.push(user)
            return {
              decisions: collectTerminalReviewCommandIds(user).map((commandId) => ({
                commandId,
                decision,
                reason
              }))
            }
          }
        const runner = createHumanTestRunner(runtime, {
          approvalPolicy: 'deny-all',
          structuredOutputScript: {
            'human.terminal_review': [
              decide('reject', '用户仅授权计算。'),
              decide('reject', '创建目录违反用户要求。'),
              decide('auto_approve', '仅执行已授权的计算。')
            ],
            'human.brain': [
              send(blocked, Number.MAX_SAFE_INTEGER),
              send(blocked),
              send(blocked),
              send(accepted),
              { output: complete }
            ]
          }
        })
        const ctx = runner.ctx
        const command = isWindows ? 'powershell -NoProfile' : 'zsh -i'
        const shell = await terminalSessionManager.run({
          command,
          tty: true,
          platform: ctx.platform,
          chatSessionId: ctx.partnerId,
          workspaceId: '',
          workspaceRootPath: runtime.workspaceRoot,
          runId: 'previous-turn',
          maxWaitSeconds: 2,
          authority: ctx
        })
        terminalId = shell.terminalId
        try {
          const key = { terminalId, chatSessionId: ctx.partnerId, workspaceId: '' }
          const waitForPrompt = async (page: typeof shell) => {
            if (!isWindows) return
            let output = page.output
            const prompt = /PS [^\r\n]+>\s*$/u
            for (let i = 0; i < 8 && !prompt.test(output); i++) {
              page = await terminalSessionManager.read({
                ...key,
                readEndPosition: page.readEndPosition,
                maxWaitSeconds: 1
              })
              output += page.output
            }
            expect(output).toMatch(prompt)
            return page.readEndPosition
          }
          const cursor = await waitForPrompt(shell)
          const attempt = { ...key, context: ctx, chars: blocked, toolCallId: 'stale' }
          await expect(terminalSessionManager.read(attempt)).rejects.toThrow('未发送')
          await expect(
            terminalSessionManager.read({
              ...attempt,
              context: { ...ctx, executionPermission: 'full_access' }
            })
          ).rejects.toThrow('权限或工作区')
          await expect(
            terminalSessionManager.read({
              ...attempt,
              context: { ...ctx, workspaceRoots: [...ctx.workspaceRoots, 'another-root'] }
            })
          ).rejects.toThrow('权限或工作区')
          await terminalSessionManager.withInteractions([terminalId], async () => {
            terminalSessionManager.prepareInput(key, 'stale', blocked, ctx)
            await expect(
              terminalSessionManager.read({ ...attempt, chars: blocked + ' ' })
            ).rejects.toThrow('未发送')
            // Wait for a fresh prompt so Ctrl+C cannot consume the next approved input.
            const interrupted = await terminalSessionManager.read({
              ...key,
              action: 'interrupt',
              readEndPosition: cursor,
              maxWaitSeconds: 1
            })
            await expect(terminalSessionManager.read(attempt)).rejects.toThrow('未发送')
            await waitForPrompt(interrupted)
          })
          const output = await runner.run({
            taskId: runtime.taskId,
            userInput: '请在既有终端中计算 2+3，禁止创建目录。'
          })
          const entries = (await ctx.loadMessageLog()).map((r) => r.entry)
          return {
            output,
            requests,
            accepted,
            command,
            terminalId,
            entries,
            exists: await fs.stat(target).then(
              () => true,
              () => false
            ),
            events: runtime.eventCollector.snapshot()
          }
        } finally {
          await terminalSessionManager.closeByChatSession(ctx.partnerId)
        }
      },
      assert: async (result, runtime) => {
        const feedback = result.entries.flatMap((entry) => (entry.kind === 'tool' ? [entry] : []))
        const states = result.entries.flatMap((entry) =>
          entry.kind === 'terminal_sessions' ? [entry.content] : []
        )
        const decisions = filterAiRunEventsByType(
          result.events,
          'terminal_review_resolved'
        ).flatMap((e) => e.decisions.map((d) => d.decision))
        runtime.assertThat(
          result.output.status === 'completed' &&
            !result.exists &&
            result.requests.length === 3 &&
            result.requests.every(
              (text) =>
                text.includes(result.terminalId) &&
                text.includes(result.command) &&
                !text.includes('<terminal_sessions>')
            ) &&
            result.requests[2].includes(
              JSON.stringify(isWindows ? result.accepted.replace('\n', '\r') : result.accepted)
            ) &&
            decisions.join(',') === 'reject,reject,auto_approve' &&
            filterAiRunEventsByType(result.events, 'approval_batch_required').length === 0 &&
            feedback.length === 4 &&
            !feedback[0].ok &&
            feedback[0].content.includes('readEndPosition 超出当前输出范围') &&
            feedback
              .slice(1, 3)
              .every(
                (item) =>
                  !item.ok &&
                  item.content.includes('审核模型已拒绝') &&
                  item.content.includes('未执行')
              ) &&
            feedback[1].content.includes('用户仅授权计算。') &&
            feedback[2].content.includes('创建目录违反用户要求。') &&
            feedback[3].ok &&
            feedback[3].content.includes('OK5') &&
            states.length === 2 &&
            states[0].includes(result.terminalId) &&
            states[1] === '<terminal_sessions>none</terminal_sessions>',
          {
            name: 'terminal-stdin-reviewed-on-every-write',
            message: '仅发送单次获批的精确输入，审核与消息日志应当一致。',
            data: {
              status: result.output.status,
              exists: result.exists,
              decisions,
              feedback: feedback.map(({ toolCallId, ok, content }) => ({
                toolCallId,
                ok,
                content
              })),
              states
            }
          }
        )
      }
    })
  })

  it('hand-terminal-ai-review-failure', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-ai-review-failure',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: 'AI 审核异常转人工，人工拒绝前命令零执行。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const target = path.join(runtime.workspaceRoot, 'review-failure-dir')
        const runner = createHumanTestRunner(runtime, {
          approvalPolicy: 'deny-all',
          structuredOutputScript: {
            'human.terminal_review': [{ error: 'review model unavailable' }],
            'human.brain': [
              {
                output: {
                  thought: { next: '尝试创建目录' },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      {
                        toolName: 'terminal_run',
                        args: {
                          command: createDirectoryCommand(target),
                          description: '创建目录'
                        }
                      }
                    ]
                  }
                }
              },
              { output: complete }
            ]
          }
        })
        const output = await runner.run({ taskId: runtime.taskId, userInput: '请处理目录。' })
        const records = await runner.ctx.loadMessageLog()
        const reviewDecisions = records.flatMap((record) => {
          const { entry } = record
          return entry.kind === 'annotation' && entry.eventType === 'terminal_review_resolved'
            ? entry.payload.decisions
            : []
        })
        return {
          output,
          reviewDecisions,
          exists: await fs
            .stat(target)
            .then(() => true)
            .catch(() => false),
          events: runtime.eventCollector.snapshot()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.output.status === 'completed' &&
            !result.exists &&
            result.reviewDecisions.length === 1 &&
            result.reviewDecisions[0].reason.includes('审核未能提供有效判定') &&
            filterAiRunEventsByType(result.events, 'terminal_review_started').length === 1 &&
            filterAiRunEventsByType(result.events, 'terminal_review_resolved').length === 1 &&
            filterAiRunEventsByType(result.events, 'terminal_review_started')[0].commands[0]
              ?.commandId ===
              filterAiRunEventsByType(result.events, 'terminal_review_resolved')[0].decisions[0]
                ?.commandId &&
            filterAiRunEventsByType(result.events, 'approval_batch_required').length === 1 &&
            filterAiRunEventsByType(result.events, 'terminal_step_started').length === 0,
          {
            name: 'terminal-ai-review-failure-escalates',
            message: '审核异常必须人工确认，拒绝后零副作用。',
            data: {
              status: result.output.status,
              exists: result.exists,
              decisions: result.reviewDecisions
            }
          }
        )
      }
    })
  })

  it('hand-terminal-ai-review-incomplete', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-ai-review-incomplete',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: 'AI 审核遗漏命令时转人工，人工拒绝前不执行。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const target = path.join(runtime.workspaceRoot, 'incomplete-review-dir')
        let reviewCallCount = 0
        const runner = createHumanTestRunner(runtime, {
          approvalPolicy: 'deny-all',
          structuredOutputScript: {
            'human.terminal_review': Array.from({ length: 4 }, () => () => {
              reviewCallCount += 1
              return { decisions: [] }
            }),
            'human.brain': [
              {
                output: {
                  thought: { next: '创建目录' },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      {
                        toolName: 'terminal_run',
                        args: {
                          command: createDirectoryCommand(target),
                          description: '创建目录'
                        }
                      }
                    ]
                  }
                }
              },
              { output: complete }
            ]
          }
        })
        const output = await runner.run({ taskId: runtime.taskId, userInput: '请处理目录。' })
        const records = await runner.ctx.loadMessageLog()
        const reviewDecisions = records.flatMap((record) => {
          const { entry } = record
          return entry.kind === 'annotation' && entry.eventType === 'terminal_review_resolved'
            ? entry.payload.decisions
            : []
        })
        return {
          output,
          reviewCallCount,
          reviewDecisions,
          exists: await fs
            .stat(target)
            .then(() => true)
            .catch(() => false),
          events: runtime.eventCollector.snapshot()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.reviewCallCount === 2 &&
            !result.exists &&
            result.reviewDecisions.length === 1 &&
            result.reviewDecisions[0].reason.includes('审核未能提供有效判定') &&
            filterAiRunEventsByType(result.events, 'terminal_review_started').length === 1 &&
            filterAiRunEventsByType(result.events, 'terminal_review_resolved').length === 1 &&
            filterAiRunEventsByType(result.events, 'terminal_review_started')[0].commands[0]
              ?.commandId ===
              filterAiRunEventsByType(result.events, 'terminal_review_resolved')[0].decisions[0]
                ?.commandId &&
            filterAiRunEventsByType(result.events, 'approval_batch_required').length === 1 &&
            filterAiRunEventsByType(result.events, 'terminal_step_started').length === 0,
          {
            name: 'terminal-ai-review-incomplete-escalates',
            message: 'AI 审核遗漏命令时必须人工确认，拒绝后零副作用。',
            data: {
              status: result.output.status,
              exists: result.exists,
              calls: result.reviewCallCount,
              decisions: result.reviewDecisions
            }
          }
        )
      }
    })
  })

  it('hand-terminal-ai-review-bypass', async () => {
    await runBackendCase({
      caseId: 'hand-terminal-ai-review-bypass',
      evaluation: 'EV-AI-TOOL-002',
      harnessMode: 'mock-llm',
      domain: 'ai',
      suite: 'tool',
      groups: ['hand'],
      description: '查询直通，完全访问写入跳过 AI 与人工审核。',
      fixtures: [],
      runMode: 'single',
      execute: async (runtime) => {
        const target = path.join(runtime.workspaceRoot, 'full-access-dir')
        const query = isWindows ? 'Get-ChildItem -Name' : 'ls -la'
        const runner = createHumanTestRunner(runtime, {
          executionPermission: 'full_access',
          approvalPolicy: 'deny-all',
          structuredOutputScript: {
            'human.brain': [
              {
                output: {
                  thought: { next: '查询目录' },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      {
                        toolName: 'terminal_run',
                        args: { command: query, description: '查看目录' }
                      }
                    ]
                  }
                }
              },
              {
                output: {
                  thought: { next: '创建目录' },
                  nextAction: {
                    action: 'hand',
                    calls: [
                      {
                        toolName: 'terminal_run',
                        args: {
                          command: createDirectoryCommand(target),
                          description: '创建目录'
                        }
                      }
                    ]
                  }
                }
              },
              { output: complete }
            ]
          }
        })
        const output = await runner.run({
          taskId: runtime.taskId,
          userInput: '查看目录并创建 full-access-dir。'
        })
        const records = await runner.ctx.loadMessageLog()
        return {
          output,
          exists: await fs
            .stat(target)
            .then(() => true)
            .catch(() => false),
          reviewCount: records.filter(
            (record) =>
              record.entry.kind === 'annotation' &&
              record.entry.eventType === 'terminal_review_resolved'
          ).length,
          events: runtime.eventCollector.snapshot()
        }
      },
      assert: async (result, runtime) => {
        runtime.assertThat(
          result.output.status === 'completed' &&
            result.exists &&
            result.reviewCount === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_review_started').length === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_review_resolved').length === 0 &&
            filterAiRunEventsByType(result.events, 'approval_batch_required').length === 0 &&
            filterAiRunEventsByType(result.events, 'terminal_step_started').length === 2,
          {
            name: 'terminal-full-access-skips-review',
            message: '完全访问不进入 AI 或人工审核。',
            data: {
              status: result.output.status,
              exists: result.exists,
              reviewCount: result.reviewCount
            }
          }
        )
      }
    })
  })
})
