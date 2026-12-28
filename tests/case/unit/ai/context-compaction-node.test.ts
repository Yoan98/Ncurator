import { estimateToolTokens } from '../../../../src/main/services/ai/human/toolBudget'
import { describe, expect, it } from 'vitest'
import { createContextCompactionNode } from '../../../../src/main/services/ai/human/node/contextCompactionNode'
import {
  buildHistoryCompactionPrompt,
  buildTurnPrefixCompactionPrompt,
  joinSplitCompactionSummary,
  wrapCompactionCheckpointContent
} from '../../../../src/main/services/ai/human/prompts/compaction'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import type {
  AiRunEvent,
  BrainContextBudgetSnapshot,
  ChatMessageLogEntry,
  ChatMessageLogRecord
} from '../../../../src/shared/types'
import {
  createWorkspaceInstructionsMessage,
  isCompactedBrainUserMessage,
  isCurrentBrainUserMessage
} from '../../../../src/main/services/ai/human/node/utils/messageTail'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { createInitialHumanState } from '../../../../src/main/services/ai/human/state/schema'
import {
  CONTEXT_COMPACTION_TAIL_RATIO,
  CONTEXT_WINDOW_UTILIZATION_RATIO,
  resolveCompactionTailTokens,
  resolveEffectiveContextWindowTokens
} from '../../../../src/main/services/ai/human/constants'
import { messagesFromLogEntries } from '../../../../src/main/services/ai/human/memory/conversationLogMessages'
import { projectBrainMessagesFromLog } from '../../../../src/main/services/ai/human/memory/brainMessageProjection'
import { estimateMessagesForContext } from '../../../../src/main/services/ai/human/memory/multimodal'

const contextWindowForTail = (retainTokens: number): number => {
  let modelContextTokens = Math.max(
    1,
    Math.ceil(retainTokens / (CONTEXT_WINDOW_UTILIZATION_RATIO * CONTEXT_COMPACTION_TAIL_RATIO))
  )
  while (
    resolveCompactionTailTokens(resolveEffectiveContextWindowTokens(modelContextTokens)) <
    retainTokens
  ) {
    modelContextTokens += 1
  }
  return modelContextTokens
}

const createContext = (): AiRunContext => {
  const ctx: Partial<AiRunContext> = {
    platform: 'macos',
    runId: 'run-compaction-shape',
    partnerId: 'partner-compaction-shape',
    partnerName: '测试伙伴',
    workspaceRoots: ['/tmp/workspace-1'],
    runStartedAt: Date.now(),
    preference: 'default',
    executionPermission: 'review',
    referenceScope: {
      selectedReferences: [],
      attachments: []
    }
  }
  return ctx as AiRunContext
}

describe('ai human history compaction prompt', () => {
  it('puts the format in the user message and locks the system role', () => {
    const prompt = buildHistoryCompactionPrompt({
      conversationText: '[user]\n填周报\n\n[ai] 已读上周'
    })
    expect(prompt.system).toContain('你是上下文摘要助手')
    expect(prompt.system).toContain('只输出结构化摘要')
    expect(prompt.system).not.toContain('## 目标')
    expect(prompt.user).toContain('<conversation>')
    expect(prompt.user).toContain('[user]')
    expect(prompt.user).toContain('填周报')
    expect(prompt.user).toContain('已读上周')
    expect(prompt.user).toContain('结构化的上下文检查点摘要')
    expect(prompt.user).toContain('供后续模型继续工作')
    expect(prompt.user).toContain('## 约束与偏好')
    expect(prompt.user).toContain('## 进度')
    expect(prompt.user).toContain('## 关键决策')
    expect(prompt.user).toContain('## 下一步')
    expect(prompt.user).toContain('## 关键上下文')
    expect(prompt.user).not.toContain('[round')
    expect(prompt.user).not.toContain('<previous-summary>')
    expect(prompt.user).not.toContain('保留旧摘要里已有的信息')
    expect(prompt.user).toContain('各栏保持简短')
  })

  it('uses the turn-prefix instruction without a previous summary', () => {
    const prompt = buildTurnPrefixCompactionPrompt({
      conversationText: '[user]\n改成按部门汇总'
    })
    expect(prompt.system).toBe(buildHistoryCompactionPrompt({ conversationText: 'x' }).system)
    expect(prompt.user).toContain('## 原始请求')
    expect(prompt.user).toContain('## 前期进展')
    expect(prompt.user).toContain('## 后缀所需上下文')
    expect(prompt.user).not.toContain('<previous-summary>')
  })

  it('joins split-turn summaries with a turn-context marker', () => {
    expect(joinSplitCompactionSummary('历史摘要', '前半轮摘要')).toContain(
      '**本轮上下文（本轮已拆分）**'
    )
    expect(joinSplitCompactionSummary('', '前半轮摘要')).toContain('无更早历史')
  })
})

const logRecord = (
  seq: number,
  entry: ChatMessageLogEntry,
  runId = 'run-compaction-shape'
): ChatMessageLogRecord => ({
  id: `log-${seq}`,
  partnerId: 'partner-compaction-shape',
  runId,
  seq,
  entry,
  createdAt: seq
})

const userEntry = (content: string): Extract<ChatMessageLogEntry, { kind: 'user' }> => ({
  kind: 'user',
  content,
  input: content,
  context: { selectedReferences: [], attachments: [] }
})

const assistantEntry = (id: string, content: string): ChatMessageLogEntry => ({
  kind: 'assistant',
  content,
  toolCalls: [{ id, name: 'terminal_run', args: { command: 'cat report.txt' } }]
})

const toolEntry = (id: string, content: string): ChatMessageLogEntry => ({
  kind: 'tool',
  toolCallId: id,
  toolName: 'terminal_run',
  ok: true,
  content
})

const costOf = (records: ChatMessageLogRecord[]): number =>
  estimateMessagesForContext(messagesFromLogEntries(records.map((record) => record.entry)))

const compactionEvents = (events: readonly AiRunEvent[]) => ({
  started: events.filter((event) => event.type === 'context_compaction_started'),
  completed: events.filter((event) => event.type === 'context_compaction_completed')
})

describe('ai human context compaction node', () => {
  it('writes a checkpoint then re-projects system, compact user, and retained tail', async () => {
    const tail = [
      logRecord(4, userEntry('continue the task')),
      logRecord(5, assistantEntry('2', 'current work')),
      logRecord(6, toolEntry('2', 'current result'))
    ]
    const records = [
      logRecord(1, userEntry('old task')),
      logRecord(2, assistantEntry('1', 'old work')),
      logRecord(3, toolEntry('1', 'old result')),
      ...tail
    ]
    const appended: ChatMessageLogEntry[] = []
    const prompts: Array<{ system: string; user: string }> = []
    const events: AiRunEvent[] = []
    let displaySample: BrainContextBudgetSnapshot | undefined
    const ctx = {
      ...createContext(),
      humanRuntimeOverrides: {
        modelContextWindowTokens: contextWindowForTail(costOf(tail))
      },
      loadMessageLog: async () => records,
      appendMessageLog: async (entries) => {
        appended.push(...entries)
      },
      chatText: async (request) => {
        prompts.push({ system: request.system, user: request.user })
        return '## 目标\n继续交付'
      },
      checkCancelled: () => undefined,
      recordContextBudget: (sample) => {
        expect(appended).toHaveLength(1)
        displaySample = sample
      },
      sendEvent: (event: AiRunEvent) => {
        if (event.type === 'context_compaction_completed') {
          expect(displaySample?.basis).toBe('post_compaction')
          expect(displaySample?.budgetTokens).toBeLessThan(24_000)
        }
        events.push(event)
      }
    } as AiRunContext
    const cache = createHumanRuntimeCache()
    cache.workspaceInstructions = {
      checked: true,
      message: createWorkspaceInstructionsMessage('same rules')
    }
    cache.currentUserLogAppended = true
    const node = createContextCompactionNode({ ctx, cache })
    const initial = createInitialHumanState({
      taskId: 'task-compact',
      userInput: 'continue the task'
    })
    initial.execution.contextBudget = {
      evaluationId: 'before',
      basis: 'usage_plus_delta',
      budgetTokens: 24_000,
      contextWindowTokens: resolveEffectiveContextWindowTokens(
        ctx.humanRuntimeOverrides?.modelContextWindowTokens
      ),
      hasCompressibleHistory: true,
      usageAvailable: true
    }
    const next = await node(initial)

    expect(prompts).toHaveLength(1)
    expect(prompts[0]?.user).toContain('<conversation>')
    expect(prompts[0]?.user).not.toContain('<previous-summary>')
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({
      kind: 'annotation',
      eventType: 'compaction_checkpoint'
    })
    if (appended[0]?.kind === 'annotation' && appended[0].eventType === 'compaction_checkpoint') {
      expect(appended[0].payload.summary).toContain('## 目标')
      expect(appended[0].payload.throughSeq).toBe(3)
    }
    expect(cache.messages?.map((m) => m.getType())).toEqual([
      'system',
      'human',
      'human',
      'human',
      'ai',
      'tool'
    ])
    expect(cache.messages?.filter((m) => m.content === 'same rules')).toHaveLength(1)
    expect(cache.messages?.[1]?.content).toBe('same rules')
    expect(isCompactedBrainUserMessage(cache.messages![2])).toBe(true)
    expect(cache.messages![2].content).toBe(wrapCompactionCheckpointContent('## 目标\n继续交付'))
    expect(String(cache.messages![3].content)).toBe('continue the task')
    expect(isCurrentBrainUserMessage(cache.messages![3])).toBe(false)
    expect(cache.messages?.filter(isCurrentBrainUserMessage)).toHaveLength(0)
    expect(next.execution.stage).toBe('context_budget')
    expect(next.execution.contextBudget).toEqual(initial.execution.contextBudget)
    expect(displaySample?.budgetTokens).toBe(
      estimateMessagesForContext(cache.messages!) + estimateToolTokens(ctx, [])
    )
    const { started, completed } = compactionEvents(events)
    expect(started).toHaveLength(1)
    expect(completed).toHaveLength(1)
    expect(started[0]).toMatchObject({
      throughSeq: 3,
      firstKeptSeq: 4,
      historyFloorSeq: -1,
      historyFloorKind: 'none',
      isSplitTurn: false,
      foldedCount: 3,
      tailCount: 3
    })
    expect(completed[0]).toMatchObject({
      throughSeq: 3,
      firstKeptSeq: 4,
      historyFloorKind: 'none',
      isSplitTurn: false,
      foldedCount: 3,
      tailCount: 3
    })
  })

  it('commits tail toolsets and preserves the saved summary across repeated compactions and runs', async () => {
    const ctx = createContext()
    const cache = createHumanRuntimeCache()
    const records = [
      logRecord(1, userEntry('previous input'), 'earlier-run'),
      logRecord(2, userEntry('current request')),
      logRecord(3, {
        kind: 'user',
        input: 'generated',
        content: 'generated',
        context: { source: 'subagent', selectedReferences: [], attachments: [] }
      }),
      logRecord(4, assistantEntry('old', 'scheduled_task_list is only text here')),
      logRecord(5, toolEntry('old', 'x'.repeat(3000))),
      logRecord(6, {
        kind: 'assistant',
        content: '',
        toolCalls: [
          {
            id: 'load',
            name: 'load_toolset',
            args: { toolsetNames: ['skill-management', 'scheduled-tasks'] }
          },
          { id: 'kb', name: 'kb_search', args: {} }
        ]
      }),
      logRecord(7, {
        kind: 'tool',
        toolName: 'load_toolset',
        toolCallId: 'load',
        ok: true,
        content: 'ok',
        displayInput: { loadingSuccessfulNames: ['skill-management'] }
      }),
      logRecord(8, {
        kind: 'tool',
        toolName: 'kb_search',
        toolCallId: 'kb',
        ok: false,
        content: 'error'
      })
    ]
    const batches: ChatMessageLogEntry[][] = []
    ctx.humanRuntimeOverrides = { modelContextWindowTokens: 2000 }
    ctx.checkCancelled = () => {}
    ctx.sendEvent = () => {}
    const requests: string[] = []
    ctx.chatText = async ({ user }) => {
      requests.push(user)
      return batches.length ? 'updated summary' : 'initial summary'
    }
    ctx.loadMessageLog = async () => [...records]
    ctx.appendMessageLog = async (entries) => {
      batches.push([...entries])
      for (const entry of entries) records.push(logRecord(records.length + 1, entry))
    }
    const node = createContextCompactionNode({ ctx, cache })
    const initial = createInitialHumanState({ taskId: 'active', userInput: 'current request' })
    initial.toolsets.loadedToolsetIds = ['scheduled-tasks', 'kb-retrieval', 'skill-management']
    cache.toolsetTools['scheduled-tasks'] = []
    const next = await node(initial)
    expect(next.toolsets.loadedToolsetIds).toEqual(['kb-retrieval', 'skill-management'])
    expect(cache.toolsetTools['scheduled-tasks']).toBeUndefined()
    expect(batches[0]).toMatchObject([
      { eventType: 'compaction_checkpoint' },
      { eventType: 'toolset_state_updated', payload: next.toolsets }
    ])
    expect(requests.join('\n')).toContain('current request')
    expect(cache.messages![1].content).toBe(
      wrapCompactionCheckpointContent(
        joinSplitCompactionSummary('initial summary', 'initial summary')
      )
    )
    requests.length = 0
    records.push(
      logRecord(11, userEntry('correction')),
      logRecord(12, assistantEntry('new', 'work')),
      logRecord(13, toolEntry('new', 'x'.repeat(2000)))
    )
    const final = await node(next)
    expect(final.toolsets.loadedToolsetIds).toEqual([])
    expect(requests.join('\n')).toContain('initial summary')
    expect(requests.join('\n')).toContain('correction')
    expect(requests.join('\n')).not.toContain('current request')
    const summary = joinSplitCompactionSummary('updated summary', 'updated summary')
    expect(cache.messages![1].content).toBe(wrapCompactionCheckpointContent(summary))

    const projected = cache.messages!.slice(1)
    const resumed = projectBrainMessagesFromLog({
      records,
      ctx,
      state: final,
      appendCurrentUser: false
    })
    expect(resumed.messages).toEqual(projected)
    const followup = projectBrainMessagesFromLog({
      records: [
        ...records,
        logRecord(
          records.length + 1,
          { ...userEntry('follow up'), messageId: 'follow' },
          'next-run'
        )
      ],
      ctx: { ...ctx, runId: 'next-run', userMessageId: 'follow' },
      state: final
    })
    expect(followup.messages.slice(0, -1)).toEqual(projected)
    expect(followup.messages.at(-1)?.content).toBe('follow up')
  })

  it('returns to budget when the log has nothing compressible', async () => {
    const prompts: Array<{ system: string; user: string }> = []
    const appended: ChatMessageLogEntry[] = []
    const events: Array<{ type: string }> = []
    const ctx = {
      ...createContext(),
      humanRuntimeOverrides: {
        modelContextWindowTokens: contextWindowForTail(32)
      },
      loadMessageLog: async () => [],
      appendMessageLog: async (entries: ChatMessageLogEntry[]) => {
        appended.push(...entries)
      },
      chatText: async (request: { system: string; user: string }) => {
        prompts.push({ system: request.system, user: request.user })
        return '## 目标\n不应调用'
      },
      checkCancelled: () => undefined,
      sendEvent: (event: { type: string }) => {
        events.push(event)
      }
    } as AiRunContext
    const cache = createHumanRuntimeCache()
    cache.currentUserLogAppended = true
    const node = createContextCompactionNode({ ctx, cache })
    const next = await node(
      createInitialHumanState({
        taskId: 'task-no-bookmark',
        userInput: 'continue the task'
      })
    )

    expect(next.execution.stage).toBe('context_budget')
    expect(prompts).toHaveLength(0)
    expect(appended).toHaveLength(0)
    expect(events.some((event) => event.type === 'context_compaction_started')).toBe(false)
    expect(cache.messages).toBeUndefined()
  })

  const splitTurn = (chatText: AiRunContext['chatText'], withHistory = true) => {
    const lastPair = [
      logRecord(8, assistantEntry('2', 'b'.repeat(400))),
      logRecord(9, toolEntry('2', 'c'.repeat(400)))
    ]
    const records = [
      logRecord(1, {
        kind: 'annotation',
        eventType: 'compaction_checkpoint',
        payload: {
          compactBlockId: 'old',
          throughSeq: 1,
          sourceMessageCount: 2,
          summary: '## 目标\n写周报'
        }
      }),
      logRecord(2, userEntry('old task')),
      logRecord(3, assistantEntry('0', 'old work')),
      logRecord(4, toolEntry('0', 'old result')),
      logRecord(5, userEntry('u'.repeat(80))),
      logRecord(6, assistantEntry('1', 'm'.repeat(8000))),
      logRecord(7, toolEntry('1', 'n'.repeat(8000))),
      ...lastPair
    ]
    const prompts: Parameters<AiRunContext['chatText']>[0][] = []
    const appended: ChatMessageLogEntry[] = []
    const events: AiRunEvent[] = []
    const ctx: AiRunContext = {
      ...createContext(),
      humanRuntimeOverrides: {
        modelContextWindowTokens: contextWindowForTail(costOf(lastPair))
      },
      loadMessageLog: async () => (withHistory ? records : records.slice(4)),
      appendMessageLog: async (entries) => {
        appended.push(...entries)
      },
      chatText: (request) => {
        prompts.push(request)
        return chatText(request)
      },
      checkCancelled: () => undefined,
      sendEvent: (event: AiRunEvent) => {
        events.push(event)
      }
    }
    const cache = createHumanRuntimeCache()
    cache.currentUserLogAppended = true
    const node = createContextCompactionNode({ ctx, cache })
    const run = () => node(createInitialHumanState({ taskId: 'task-split', userInput: 'continue' }))
    return { ctx, cache, run, prompts, appended, events }
  }

  it('starts both summaries together and commits one ordered checkpoint when history finishes last', async () => {
    const history = Promise.withResolvers<string>()
    const prefix = Promise.withResolvers<string>()
    const { run, cache, prompts, appended, events } = splitTurn(({ user }) =>
      user.includes('## 原始请求') ? prefix.promise : history.promise
    )
    const pending = run()
    await Promise.resolve()
    expect(prompts).toHaveLength(2)
    prefix.resolve('前半轮摘要')
    await prefix.promise
    expect(appended).toHaveLength(0)
    expect(cache.messages).toBeUndefined()
    history.resolve('历史摘要')
    await pending

    expect(prompts).toHaveLength(2)
    expect(prompts[0]?.user).not.toContain('<previous-summary>')
    expect(prompts[0]?.user).toContain('此前的对话历史已压缩为以下摘要')
    expect(prompts[0]?.user).toContain('## 目标\n写周报')
    expect(prompts[1]?.user).toContain('## 原始请求')
    expect(prompts[1]?.user).not.toContain('<previous-summary>')
    expect(appended).toHaveLength(1)
    expect(appended[0]).toMatchObject({
      kind: 'annotation',
      eventType: 'compaction_checkpoint',
      payload: { summary: joinSplitCompactionSummary('历史摘要', '前半轮摘要'), throughSeq: 7 }
    })
    expect(cache.messages?.map((message) => message.getType())).toEqual([
      'system',
      'human',
      'ai',
      'tool'
    ])
    expect(isCompactedBrainUserMessage(cache.messages![1]!)).toBe(true)
    expect(cache.messages?.some((message) => String(message.content) === 'u'.repeat(80))).toBe(
      false
    )
    expect(cache.messages?.filter(isCurrentBrainUserMessage)).toHaveLength(0)
    expect(compactionEvents(events).started).toHaveLength(1)
    expect(compactionEvents(events).completed).toHaveLength(1)
    expect(compactionEvents(events).completed[0]).toMatchObject({
      throughSeq: 7,
      firstKeptSeq: 8,
      historyFloorSeq: 1,
      historyFloorKind: 'compaction',
      isSplitTurn: true,
      foldedCount: 6,
      tailCount: 2
    })
  })

  it('skips the history request when only the current turn is folded', async () => {
    const { run, prompts, appended } = splitTurn(async () => '前半轮摘要', false)
    await run()
    expect(prompts).toHaveLength(1)
    expect(prompts[0].user).toContain('## 原始请求')
    expect(appended).toMatchObject([
      { payload: { summary: joinSplitCompactionSummary('', '前半轮摘要') } }
    ])
  })

  it.each(['history', 'prefix'])(
    'cancels and drains the other request on %s failure',
    async (branch) => {
      const failure = new Error(branch)
      let settled = false
      const { run, prompts, appended, cache, events } = splitTurn(async ({ user, signal }) => {
        if ((user.includes('## 原始请求') ? 'prefix' : 'history') === branch) throw failure
        await new Promise<void>((resolve) =>
          signal!.addEventListener('abort', () => resolve(), { once: true })
        )
        await new Promise<void>((resolve) => setImmediate(resolve))
        settled = true
        throw new Error('cancelled sibling')
      })
      cache.lastBrainInputTokens = 42
      await expect(run()).rejects.toBe(failure)
      expect(prompts).toHaveLength(2)
      expect(settled).toBe(true)
      expect(appended).toHaveLength(0)
      expect(cache.messages).toBeUndefined()
      expect(cache.lastBrainInputTokens).toBe(42)
      expect(compactionEvents(events).completed).toHaveLength(0)
    }
  )

  it('does not fold away the original messages on a blank summary', async () => {
    const { run, appended } = splitTurn(async ({ user }) =>
      user.includes('## 原始请求') ? '   ' : '历史摘要'
    )
    await expect(run()).rejects.toMatchObject({ providerCode: 'invalid_output' })
    expect(appended).toHaveLength(0)
  })

  it('checks for cancellation again before persisting the completed summaries', async () => {
    let returned = 0
    const { ctx, run, appended, events } = splitTurn(async () => {
      returned++
      return '摘要'
    })
    ctx.checkCancelled = () => {
      if (returned === 2) throw new Error('stopped')
    }
    await expect(run()).rejects.toThrow('stopped')
    expect(appended).toHaveLength(0)
    expect(compactionEvents(events).completed).toHaveLength(0)
  })
})
