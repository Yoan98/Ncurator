import { describe, expect, it } from 'vitest'
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages'
import type { ChatMessageLogEntry, ChatMessageLogRecord } from '../../../../src/shared/types'
import type { UserSkill } from '../../../../src/shared/userSkills'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import {
  renderUserSkills,
  type UserSkillReader
} from '../../../../src/main/services/ai/human/userSkills'
import { refreshSystemContext } from '../../../../src/main/services/ai/human/systemContext'
import { HUMAN_MAX_ACTIVE_TOOLS } from '../../../../src/main/services/ai/human/constants'
import { EXTERNAL_RUNTIME_TOOLSET_IDS } from '../../../../src/main/services/ai/human/toolsets'
import { createHumanGraphRunner } from '../../../../src/main/services/ai/human/graph/humanGraph'
import { createToolsetLoadingNode } from '../../../../src/main/services/ai/human/node/toolsetLoadingNode'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { createInitialHumanState } from '../../../../src/main/services/ai/human/state/schema'
import { projectMessageLogRecords } from '../../../../src/main/services/ai/human/memory/transcript'
import { createLoadToolsetSchema } from '../../../../src/main/services/ai/human/tools/agentControl/toolSchemas'

const LOAD_TOOLSET_SCHEMA = createLoadToolsetSchema(EXTERNAL_RUNTIME_TOOLSET_IDS)
const skill = (name: string): UserSkill => ({ name, description: `Description ${name}` })

// Unit-only reader seam; both production loaders, graph, prompts and log projection are exercised.
const fixture = () => {
  const enabled = new Map<string, string>([
    ['b', 'BODY_B'],
    ['a', 'BODY_A']
  ])
  const log: ChatMessageLogEntry[] = []
  const reader: UserSkillReader & { getRootDirectory: () => string } = {
    getRootDirectory: () => '/skills',
    listEnabled: (partnerId) => (partnerId === 'partner-a' ? [...enabled.keys()].map(skill) : [])
  }
  const ctx = {
    partnerId: 'partner-a',
    partnerName: 'Partner',
    partnerMemory: {
      get: () => ({ enabled: true, partner: { confirmed: '' }, global: { confirmed: '' } })
    },
    runId: 'run-a',
    platform: 'macos',
    executionPermission: 'review',
    userSkillService: reader,
    workspaceRoots: ['/tmp'],
    checkCancelled: () => {},
    sendEvent: () => {},
    appendMessageLog: async (entries: ChatMessageLogEntry[]) => {
      log.push(...entries)
    }
  } as AiRunContext
  const cache = createHumanRuntimeCache()
  cache.messages = [new SystemMessage('initial'), new HumanMessage('task')]
  const state = createInitialHumanState({ taskId: 'task-a', userInput: 'task' })
  const loadToolsets = (names: string[], previous = state) =>
    createToolsetLoadingNode({ ctx, cache })({
      ...previous,
      execution: {
        ...previous.execution,
        pendingRound: {
          thought: { text: 'load registered tools' },
          nextAction: {
            action: 'toolset_loading',
            wantLoadToolsetNames: names,
            toolCallId: 'toolset-a'
          }
        }
      }
    })
  return { enabled, log, reader, ctx, cache, state, loadToolsets }
}

type ToolStep = { name: string; args: Record<string, string[]> }
const graphFixture = (steps: Array<ToolStep | ToolStep[]> = []) => {
  const f = fixture()
  const records: ChatMessageLogRecord[] = []
  const calls: Array<{ text: string; system: string; tools: string[] }> = []
  const compactionInputs: string[] = []
  const ctx: AiRunContext = {
    ...f.ctx,
    platform: 'macos',
    preference: 'default',
    runStartedAt: 0,
    userMessageId: 'user-run-1',
    referenceScope: { selectedReferences: [], attachments: [] },
    hasPendingUserMessages: () => false,
    waitForPendingUserMessageSubmissions: async () => {},
    listFileChangeRecords: async () => [],
    loadMessageLog: async () => [...records],
    appendMessageLog: async (entries) => {
      for (const entry of entries) {
        const seq = records.length + 1
        records.push({
          id: `log-${seq}`,
          partnerId: ctx.partnerId,
          runId: ctx.runId,
          seq,
          entry,
          createdAt: seq
        })
      }
    },
    chatText: async (request) => {
      compactionInputs.push(request.user)
      return 'History summarized; continue the current task.'
    },
    chatTools: async (request) => {
      calls.push({
        text: request.messages.map((message) => String(message.content)).join('\n'),
        system: String(request.messages[0].content),
        tools: request.tools.map((tool) => tool.name)
      })
      const step = steps[calls.length - 1]
      if (step) {
        return {
          message: new AIMessage({
            content: '',
            tool_calls: (Array.isArray(step) ? step : [step]).map((item, index) => ({
              id: index ? 'extra-' + calls.length : 'load-' + calls.length,
              name: item.name,
              args: item.args,
              type: 'tool_call' as const
            }))
          }),
          finishReason: 'tool_calls'
        }
      }
      return { message: new AIMessage('Task complete.'), finishReason: 'stop' }
    }
  }
  const run = async (number: number) => {
    ctx.runId = `run-${number}`
    ctx.userMessageId = `user-run-${number}`
    return createHumanGraphRunner({ ctx })({
      taskId: `task-${number}`,
      userInput: 'Continue task.'
    })
  }
  return { ...f, records, calls, compactionInputs, ctx, run }
}

describe('user instruction skill runtime', () => {
  it('exposes one strict loader schema and scopes the instruction catalog', () => {
    const f = fixture()
    expect(LOAD_TOOLSET_SCHEMA.parse({ toolsetNames: ['scheduled-tasks'] })).toEqual({
      toolsetNames: ['scheduled-tasks']
    })
    expect(LOAD_TOOLSET_SCHEMA.safeParse({ toolsetIds: ['scheduled-tasks'] }).success).toBe(false)
    expect(
      LOAD_TOOLSET_SCHEMA.safeParse({
        toolsetNames: ['scheduled-tasks'],
        toolsetIds: ['scheduled-tasks']
      }).success
    ).toBe(false)
    expect(LOAD_TOOLSET_SCHEMA.safeParse({ toolsetNames: [] }).success).toBe(false)
    expect(LOAD_TOOLSET_SCHEMA.safeParse({ toolsetNames: [''] }).success).toBe(false)
    expect(LOAD_TOOLSET_SCHEMA.safeParse({ skillNames: ['a'] }).success).toBe(false)
    expect(
      LOAD_TOOLSET_SCHEMA.safeParse({ toolsetNames: ['scheduled-tasks'], skillNames: ['a'] })
        .success
    ).toBe(false)
    const catalog = renderUserSkills(f.ctx)
    expect(catalog.indexOf('- a：')).toBeLessThan(catalog.indexOf('- b：'))
    expect(catalog).not.toContain('user:')
    expect(catalog).not.toContain('createdAt')
    expect(catalog).not.toContain('directoryName')
    expect(catalog).not.toContain('BODY_A')
    f.enabled.delete('b')
    f.enabled.set('b', 'BODY_B')
    expect(renderUserSkills(f.ctx)).toBe(catalog)
    expect(renderUserSkills({ ...f.ctx, partnerId: 'another-partner' })).toBe('')
  })

  it('rejects legacy toolset arguments before loading and accepts a corrected name request', async () => {
    const { calls, records, run } = graphFixture([
      { name: 'load_toolset', args: { toolsetIds: ['scheduled-tasks'] } },
      { name: 'load_toolset', args: { toolsetNames: ['scheduled-tasks'] } }
    ])

    expect((await run(1)).status).toBe('completed')
    expect(calls).toHaveLength(3)
    expect(calls[0].tools).not.toContain('scheduled_task_list')
    expect(calls[1].tools).not.toContain('scheduled_task_list')
    expect(calls[1].text).toContain('toolsetNames')
    expect(calls[2].tools).toContain('scheduled_task_list')
    const feedback = records.flatMap(({ entry }) =>
      entry.kind === 'tool' && entry.toolName === 'load_toolset' ? [entry] : []
    )
    expect(feedback).toHaveLength(2)
    expect(feedback[0].ok).toBe(false)
    expect(feedback[1].ok).toBe(true)
    expect(projectMessageLogRecords(records).loadedToolsetIds).toEqual(['scheduled-tasks'])
  })

  it('binds loaded tools only on the next request and keeps them across runs', async () => {
    const { calls, records, run } = graphFixture([
      [
        { name: 'load_toolset', args: { toolsetNames: ['browser'] } },
        { name: 'browser_list_tabs', args: {} }
      ]
    ])
    expect((await run(1)).status).toBe('completed')
    expect(calls[0].tools).not.toContain('browser_list_tabs')
    expect(calls[1].tools).toContain('browser_list_tabs')
    expect(
      records.some(
        ({ entry }) =>
          entry.kind === 'tool' &&
          entry.toolName === 'browser_list_tabs' &&
          !entry.ok &&
          entry.error?.includes('未加载')
      )
    ).toBe(true)
    expect((await run(2)).status).toBe('completed')
    expect(calls[2].tools).toEqual(calls[1].tools)
  })

  it('evicts a whole toolset without discarding a shared family cache', async () => {
    const f = fixture()
    let state = await f.loadToolsets(['browser', 'scheduled-tasks', 'kb-retrieval'])
    const original = f.cache.familyToolsets.browser
    expect(original).toHaveLength(7)
    state = await f.loadToolsets(['browser'], state)
    expect(f.cache.familyToolsets.browser).toBe(original)
    state = await f.loadToolsets([...EXTERNAL_RUNTIME_TOOLSET_IDS], state)
    expect(state.toolsets.loadedToolsetIds).toEqual(['browser', 'scheduled-tasks', 'kb-retrieval'])
    expect(f.cache.familyToolsets.browser).toBe(original)
    state = await f.loadToolsets(['skill-management'], state)
    expect(state.toolsets.loadedToolsetIds).toEqual([
      'scheduled-tasks',
      'kb-retrieval',
      'skill-management'
    ])
    expect(state.execution.lastToolsetLoadingOutcome).toMatchObject({
      activeToolCount: 19,
      evictedToolsetIds: ['browser']
    })
    expect(f.cache.toolsetTools.browser).toBeUndefined()
    // 淘汰只移除该工具包的绑定；执行族缓存保留，重新加载复用同一批工具实例。
    expect(f.cache.familyToolsets.browser).toBe(original)
    expect(f.cache.toolsetTools['scheduled-tasks']).toBeDefined()
    expect(f.cache.toolsetTools['kb-retrieval']).toBeDefined()
    await f.loadToolsets(['browser'], state)
    expect(f.cache.familyToolsets.browser).toBe(original)
    expect(f.cache.toolsetTools.browser).toHaveLength(7)
  })

  it('excludes parent-only toolsets and emits no successful load event for children', async () => {
    const { ctx, loadToolsets, cache } = fixture()
    ctx.isSubagent = true
    const stepTools: string[][] = []
    ctx.sendEvent = (event) => {
      if (event.type === 'human_step') stepTools.push(event.availableToolNames)
    }
    const loaded = await loadToolsets(['scheduled-tasks', 'skill-management'])
    expect(loaded.execution.lastToolsetLoadingOutcome).toMatchObject({
      activeToolCount: 9,
      evictedToolsetIds: [],
      skippedUnknownToolsetNames: ['scheduled-tasks', 'skill-management']
    })
    expect(loaded.toolsets.loadedToolsetIds).toEqual([])
    expect(cache.toolsetTools['skill-management']).toBeUndefined()
    expect(cache.toolsetTools['scheduled-tasks']).toBeUndefined()
    expect(stepTools).toEqual([])
  })

  it('filters restored parent-only tools from child runs', async () => {
    const { records, calls, ctx, run } = graphFixture()
    ctx.isSubagent = true
    await ctx.appendMessageLog([
      {
        kind: 'annotation',
        eventType: 'toolset_state_updated',
        payload: { loadedToolsetIds: [...EXTERNAL_RUNTIME_TOOLSET_IDS] }
      }
    ])
    expect((await run(1)).status).toBe('completed')
    expect(calls[0].tools).toHaveLength(20)
    expect(calls[0].tools).toContain('browser_open')
    expect(calls[0].tools).toEqual(expect.arrayContaining(['terminal_run', 'terminal_write_stdin']))
    expect(calls[0].tools).not.toContain('skill_list')
    expect(calls[0].tools).not.toContain('scheduled_task_list')
    expect(calls[0].tools).not.toContain('memory')
    expect(projectMessageLogRecords(records).loadedToolsetIds).toEqual(
      EXTERNAL_RUNTIME_TOOLSET_IDS.filter(
        (id) =>
          id !== 'scheduled-tasks' &&
          id !== 'skill-management' &&
          id !== 'subagent' &&
          id !== 'chat-history'
      )
    )
    expect((await run(2)).status).toBe('completed')
    expect(calls[1].tools).toEqual(calls[0].tools)
    expect(
      records.filter(
        ({ entry }) => entry.kind === 'annotation' && entry.eventType === 'toolset_state_updated'
      )
    ).toHaveLength(2)
  })

  it('keeps registered tools under budget without repeating snapshots', async () => {
    const { records, calls, ctx, run } = graphFixture()
    const ordered = [
      'skill-management',
      ...EXTERNAL_RUNTIME_TOOLSET_IDS.filter((id) => id !== 'skill-management')
    ]
    await ctx.appendMessageLog([
      {
        kind: 'annotation',
        eventType: 'toolset_state_updated',
        payload: { loadedToolsetIds: ordered }
      }
    ])
    expect((await run(1)).status).toBe('completed')
    const projection = projectMessageLogRecords(records)
    expect(calls[0].tools.length).toBeLessThanOrEqual(HUMAN_MAX_ACTIVE_TOOLS)
    expect(projection.loadedToolsetIds).toEqual([
      'subagent',
      'browser',
      'scheduled-tasks',
      'chat-history'
    ])
    expect(calls[0].tools).toHaveLength(25)
    expect(projection.loadedToolsetIds.length).toBeLessThanOrEqual(ordered.length)
    expect(calls[0].tools).not.toContain('skill_list')
    expect(calls[0].tools).not.toContain('kb_search')
    expect(calls[0].tools).not.toContain('cua_run_code')
    expect(calls[0].tools).toContain('delegate_to_subagent')
    expect(calls[0].tools).toContain('read_chat_history')
    expect(calls[0].tools).toContain('scheduled_task_list')
    expect(calls[0].system).not.toContain('BODY_A')
    const snapshotCount = () =>
      records.filter(
        ({ entry }) => entry.kind === 'annotation' && entry.eventType === 'toolset_state_updated'
      ).length
    expect(snapshotCount()).toBe(2)
    expect((await run(2)).status).toBe('completed')
    expect(calls[1].tools).toEqual(calls[0].tools)
    expect(snapshotCount()).toBe(2)
    await ctx.appendMessageLog([
      {
        kind: 'annotation',
        eventType: 'toolset_state_updated',
        payload: { loadedToolsetIds: ['skill-management'] }
      }
    ])
    expect((await run(3)).status).toBe('completed')
    expect(calls[2].tools).toContain('skill_list')
    expect(calls[2].system).not.toContain('BODY_A')
  })

  it('reconciles a full active set when memory becomes available mid-run', async () => {
    const f = fixture()
    const memory = f.ctx.partnerMemory
    f.ctx.partnerMemory = undefined
    f.state.toolsets.loadedToolsetIds = [
      'kb-retrieval',
      'browser',
      'scheduled-tasks',
      'skill-management'
    ]
    const initial = await refreshSystemContext(f)
    expect(initial.toolsets.loadedToolsetIds).toHaveLength(4)
    f.cache.toolsetTools['kb-retrieval'] = []
    f.ctx.partnerMemory = memory
    const next = await refreshSystemContext(f)
    expect(next.toolsets.loadedToolsetIds).toEqual([
      'browser',
      'scheduled-tasks',
      'skill-management'
    ])
    expect(f.cache.toolsetTools['kb-retrieval']).toBeUndefined()
    expect(f.log).toEqual([
      { kind: 'annotation', eventType: 'toolset_state_updated', payload: next.toolsets }
    ])
  })

  it('refreshes enabled names without injecting skill bodies', async () => {
    const f = fixture()
    await refreshSystemContext(f)
    expect(f.cache.messages![0].content).toContain('SKILL.md')
    expect(f.cache.messages![0].content).toContain('Description a')
    f.enabled.delete('a')
    await refreshSystemContext(f)
    expect(f.cache.messages![0].content).not.toContain('Description a')
    expect(f.cache.messages![0].content).not.toContain('BODY_B')
    expect(f.cache.messages).toHaveLength(2)
  })
})
