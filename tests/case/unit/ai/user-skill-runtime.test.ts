import { describe, expect, it } from 'vitest'
import { AIMessage, HumanMessage, SystemMessage } from '@langchain/core/messages'
import type { ChatMessageLogEntry, ChatMessageLogRecord } from '../../../../src/shared/types'
import type { UserSkill } from '../../../../src/shared/userSkills'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import {
  loadCurrentUserSkills,
  renderUserSkills,
  type UserSkillReader
} from '../../../../src/main/services/ai/human/userSkills'
import { refreshSystemContext } from '../../../../src/main/services/ai/human/systemContext'
import { MAX_USER_SKILL_BODY_BYTES } from '../../../../src/shared/userSkills'
import { HUMAN_MAX_ACTIVE_TOOLS } from '../../../../src/main/services/ai/human/constants'
import { EXTERNAL_RUNTIME_TOOLSET_IDS } from '../../../../src/main/services/ai/human/toolsets'
import { createHumanGraphRunner } from '../../../../src/main/services/ai/human/graph/humanGraph'
import { createSkillLoadingNode } from '../../../../src/main/services/ai/human/node/skillLoadingNode'
import { createToolsetLoadingNode } from '../../../../src/main/services/ai/human/node/toolsetLoadingNode'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { createInitialHumanState } from '../../../../src/main/services/ai/human/state/schema'
import { projectMessageLogRecords } from '../../../../src/main/services/ai/human/memory/transcript'
import {
  LOAD_SKILL_SCHEMA,
  createLoadToolsetSchema
} from '../../../../src/main/services/ai/human/tools/agentControl/toolSchemas'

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
    listEnabled: (partnerId) => (partnerId === 'partner-a' ? [...enabled.keys()].map(skill) : []),
    loadEnabled: (partnerId, id) => {
      const body = enabled.get(id)
      if (partnerId !== 'partner-a' || body === undefined) throw new Error('not enabled')
      return { skill: skill(id), body, resourceBase: `/skills/${id}` }
    }
  }
  const ctx = {
    partnerId: 'partner-a',
    partnerName: 'Partner',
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
  const loadSkills = (ids: string[], previous = state) =>
    createSkillLoadingNode({ ctx, cache })({
      ...previous,
      execution: {
        ...previous.execution,
        pendingRound: {
          thought: { text: 'load instructions' },
          nextAction: { action: 'skill_loading', wantLoadSkillNames: ids, toolCallId: 'skill-a' }
        }
      }
    })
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
  return { enabled, log, reader, ctx, cache, state, loadSkills, loadToolsets }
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
  it('exposes separate strict string-array loader schemas and scopes the instruction catalog', () => {
    const f = fixture()
    expect(LOAD_SKILL_SCHEMA.parse({ skillNames: ['a'] })).toEqual({ skillNames: ['a'] })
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
    expect(LOAD_SKILL_SCHEMA.safeParse({ toolsetNames: ['scheduled-tasks'] }).success).toBe(false)
    expect(LOAD_TOOLSET_SCHEMA.safeParse({ skillNames: ['a'] }).success).toBe(false)
    expect(LOAD_SKILL_SCHEMA.safeParse({ skillNames: ['user:a'] }).success).toBe(false)
    expect(
      LOAD_SKILL_SCHEMA.safeParse({ skillNames: ['a'], toolsetNames: ['scheduled-tasks'] }).success
    ).toBe(false)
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

  it('loads instructions without registering tools and deduplicates repeated loading', async () => {
    const f = fixture()
    let state = await f.loadSkills(['a', 'a', 'missing'])
    expect(state.toolsets.loadedToolsetIds).toEqual([])
    expect(state.skills.loadedSkillNames).toEqual(['a'])
    expect(state.execution.lastSkillLoadingOutcome).toMatchObject({
      loadedSkillNames: ['a'],
      unavailableSkills: [{ name: 'missing', error: '技能不可用' }]
    })
    expect(f.cache.familyToolsets).toEqual({})
    expect(f.cache.toolsetTools).toEqual({})
    state = await f.loadSkills(['a'], state)
    expect(state.execution.lastSkillLoadingOutcome).toMatchObject({
      loadedSkillNames: [],
      skippedDuplicateSkillNames: ['a']
    })
    state = await refreshSystemContext({ ...f, state })
    const firstPrompt = String(f.cache.messages![0].content)
    await refreshSystemContext({ ...f, state })
    expect(String(f.cache.messages![0].content)).toBe(firstPrompt)
    expect(firstPrompt.split('BODY_A')).toHaveLength(2)
    expect(firstPrompt).toContain('/skills/a')
    expect(JSON.stringify(f.log)).not.toContain('BODY_A')
    state = await f.loadSkills(['b'], state)
    state = await f.loadSkills(['a'], state)
    await refreshSystemContext({ ...f, state })
    const orderedPrompt = String(f.cache.messages![0].content)
    expect(state.skills.loadedSkillNames).toEqual(['a', 'b'])
    expect(orderedPrompt.indexOf('BODY_A')).toBeLessThan(orderedPrompt.indexOf('BODY_B'))
    expect(orderedPrompt.indexOf('<本机信息与文件约定>')).toBeLessThan(
      orderedPrompt.indexOf('<工具组目录>')
    )
    expect(orderedPrompt).toContain('</工具组目录>')
    expect(orderedPrompt.indexOf('</工具组目录>')).toBeLessThan(
      orderedPrompt.indexOf('<skill目录>')
    )
    expect(orderedPrompt).not.toContain('user:')
  })

  it('rejects cross-kind IDs while preserving independent state and tool budgets', async () => {
    const f = fixture()
    let state = await f.loadSkills(['scheduled-tasks', 'a'])
    expect(state.toolsets.loadedToolsetIds).toEqual([])
    expect(state.skills.loadedSkillNames).toEqual(['a'])
    expect(state.execution.lastSkillLoadingOutcome).toMatchObject({
      loadedSkillNames: ['a'],
      unavailableSkills: [{ name: 'scheduled-tasks', error: '技能不可用' }]
    })
    expect(f.cache.toolsetTools).toEqual({})
    state = await f.loadToolsets(['b', 'scheduled-tasks'], state)
    expect(state.toolsets.loadedToolsetIds).toEqual(['scheduled-tasks'])
    expect(state.skills.loadedSkillNames).toEqual(['a'])
    expect(state.execution.lastToolsetLoadingOutcome).toMatchObject({
      loadedToolsetIds: ['scheduled-tasks'],
      skippedUnknownToolsetNames: ['b']
    })
    expect(Object.keys(f.cache.toolsetTools)).toEqual(['scheduled-tasks'])
    const projection = projectMessageLogRecords(
      f.log.map((entry, i) => ({ seq: i + 1, entry })) as ChatMessageLogRecord[]
    )
    expect(projection.loadedToolsetIds).toEqual(['scheduled-tasks'])
    expect(projection.loadedSkillNames).toEqual(['a'])
    expect(f.log).toContainEqual(
      expect.objectContaining({
        kind: 'annotation',
        eventType: 'skill_state_updated',
        payload: { loadedSkillNames: ['a'] }
      })
    )
    expect(f.log).toContainEqual(
      expect.objectContaining({
        kind: 'annotation',
        eventType: 'toolset_state_updated',
        payload: { loadedToolsetIds: ['scheduled-tasks'] }
      })
    )
  })

  it('does not resolve either loader as a fallback for cross-kind-only requests', async () => {
    const f = fixture()
    const skillState = await f.loadSkills(['scheduled-tasks'])
    expect(skillState.execution.lastSkillLoadingOutcome).toMatchObject({
      loadedSkillNames: [],
      unavailableSkills: [{ name: 'scheduled-tasks', error: '技能不可用' }]
    })
    const toolsetState = await f.loadToolsets(['a'], skillState)
    expect(toolsetState.execution.lastToolsetLoadingOutcome).toMatchObject({
      loadedToolsetIds: [],
      skippedUnknownToolsetNames: ['a']
    })
    expect(toolsetState.skills.loadedSkillNames).toEqual([])
    expect(toolsetState.toolsets.loadedToolsetIds).toEqual([])
    expect(f.cache.toolsetTools).toEqual({})
    expect(String(f.cache.messages![0].content)).not.toContain('BODY_A')
  })

  it('revalidates edited, disabled and deleted instructions and persists only skill revocation', async () => {
    const f = fixture()
    let state = await f.loadToolsets(['scheduled-tasks'])
    state = await f.loadSkills(['a'], state)
    state = await refreshSystemContext({ ...f, state })
    f.enabled.set('a', 'UPDATED_BODY')
    state = await refreshSystemContext({ ...f, state })
    expect(String(f.cache.messages![0].content)).toContain('UPDATED_BODY')
    expect(String(f.cache.messages![0].content)).not.toContain('BODY_A')
    f.enabled.delete('a')
    state = await refreshSystemContext({ ...f, state })
    expect(state.skills.loadedSkillNames).toEqual([])
    expect(state.toolsets.loadedToolsetIds).toEqual(['scheduled-tasks'])
    expect(Object.keys(f.cache.toolsetTools)).toEqual(['scheduled-tasks'])
    expect(String(f.cache.messages![0].content)).not.toContain('UPDATED_BODY')
    expect(f.log.at(-1)).toMatchObject({
      eventType: 'skill_state_updated',
      payload: { loadedSkillNames: [] }
    })
    f.enabled.set('a', 'RE_ENABLED')
    await refreshSystemContext({ ...f, state })
    expect(String(f.cache.messages![0].content)).not.toContain('RE_ENABLED')
  })

  it('ignores legacy or malformed snapshots and restores only valid independent loader IDs', () => {
    // Historical JSON is read as data, not trusted as the current annotation contract.
    const records = [
      {
        seq: 1,
        entry: {
          kind: 'annotation',
          eventType: 'skill_state_updated',
          payload: { learnedSkillIds: ['scheduled-tasks', 'user:stale'] }
        }
      },
      {
        seq: 2,
        entry: {
          kind: 'annotation',
          eventType: 'skill_state_updated',
          payload: { loadedSkillNames: 'user:stale' }
        }
      },
      {
        seq: 3,
        entry: {
          kind: 'annotation',
          eventType: 'toolset_state_updated',
          payload: { loadedToolsetIds: null }
        }
      }
    ] as ChatMessageLogRecord[]
    expect(() => projectMessageLogRecords(records)).not.toThrow()
    expect(projectMessageLogRecords(records)).toMatchObject({
      loadedSkillNames: [],
      loadedToolsetIds: []
    })
    records.push(
      {
        seq: 4,
        entry: {
          kind: 'annotation',
          eventType: 'toolset_state_updated',
          payload: { loadedToolsetIds: ['scheduled-tasks'] }
        }
      } as ChatMessageLogRecord,
      {
        seq: 5,
        entry: {
          kind: 'annotation',
          eventType: 'skill_state_updated',
          payload: { loadedSkillNames: ['a'] }
        }
      } as ChatMessageLogRecord
    )
    expect(projectMessageLogRecords(records)).toMatchObject({
      loadedToolsetIds: ['scheduled-tasks'],
      loadedSkillNames: ['a']
    })
  })

  it('restores IDs after compaction without stale bodies or another partner instructions', async () => {
    const f = fixture()
    const toolsetState = await f.loadToolsets(['scheduled-tasks'])
    await f.loadSkills(['a', 'b'], toolsetState)
    const records = f.log.map((entry, i) => ({ seq: i + 1, entry })) as ChatMessageLogRecord[]
    const projection = projectMessageLogRecords(records)
    f.enabled.delete('b')
    f.enabled.set('a', 'CURRENT_BODY')
    f.cache.messages = [new SystemMessage('rebuilt'), new HumanMessage('compacted summary')]
    const restored = await refreshSystemContext({
      ...f,
      state: {
        ...f.state,
        toolsets: { loadedToolsetIds: projection.loadedToolsetIds },
        skills: { loadedSkillNames: projection.loadedSkillNames }
      }
    })
    expect(restored.skills.loadedSkillNames).toEqual(['a'])
    expect(restored.toolsets.loadedToolsetIds).toEqual(['scheduled-tasks'])
    expect(String(f.cache.messages![0].content)).toContain('CURRENT_BODY')
    expect(String(f.cache.messages![0].content)).not.toContain('BODY_B')
    expect(loadCurrentUserSkills({ ...f.ctx, partnerId: 'another-partner' }, ['a'])).toEqual([])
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

  it('runs both real graph loaders, restore and compaction with independent tools and stable skill prompts', async () => {
    const { enabled, records, calls, compactionInputs, ctx, run } = graphFixture([
      { name: 'load_toolset', args: { toolsetNames: ['scheduled-tasks'] } },
      { name: 'load_skill', args: { skillNames: ['a'] } },
      { name: 'load_skill', args: { skillNames: ['a'] } }
    ])

    expect((await run(1)).status).toBe('completed')
    expect(calls).toHaveLength(4)
    expect(calls[0].system).toContain('scheduled-tasks')
    expect(calls[0].tools).not.toContain('scheduled_task_list')
    expect(calls[1].tools).toContain('scheduled_task_list')
    expect(calls[1].text).not.toContain('BODY_A')
    expect(calls[2].text.split('BODY_A')).toHaveLength(2)
    expect(calls[2].text).toContain('/skills/a')
    expect(calls[2].tools).toEqual(calls[1].tools)
    expect(calls[3].tools).toEqual(calls[1].tools)
    expect(calls[3].system).toBe(calls[2].system)
    expect(calls[3].system.split('BODY_A')).toHaveLength(2)
    expect(calls[0].tools.filter((name) => name.startsWith('load_')).sort()).toEqual([
      'load_skill',
      'load_toolset'
    ])
    const loadedTools = calls[1].tools
    expect(projectMessageLogRecords(records)).toMatchObject({
      loadedToolsetIds: ['scheduled-tasks'],
      loadedSkillNames: ['a']
    })

    // A new graph has no runtime cache: restore each kind's IDs and reread current instructions.
    enabled.set('a', 'EDITED_BODY')
    expect((await run(2)).status).toBe('completed')
    expect(calls.at(-1)!.text).toContain('EDITED_BODY')
    expect(calls.at(-1)!.text).not.toContain('BODY_A')
    expect(calls.at(-1)!.tools).toEqual(loadedTools)

    // Exercise production budget -> compaction -> projection -> brain, not a synthetic checkpoint.
    await ctx.appendMessageLog([
      {
        kind: 'user',
        content: 'An earlier long task. '.repeat(8000),
        input: 'old task',
        context: { selectedReferences: [], attachments: [] }
      },
      { kind: 'assistant', content: 'Earlier work completed. '.repeat(8000), toolCalls: [] }
    ])
    ctx.humanRuntimeOverrides = { modelContextWindowTokens: 12000 }
    expect((await run(3)).status).toBe('completed')
    expect(compactionInputs.length).toBeGreaterThan(0)
    expect(compactionInputs.join('\n')).not.toContain('BODY_A')
    expect(compactionInputs.join('\n')).not.toContain('EDITED_BODY')
    expect(
      records.some(
        (record) =>
          record.entry.kind === 'annotation' && record.entry.eventType === 'compaction_checkpoint'
      )
    ).toBe(true)
    expect(calls.at(-1)!.text.split('EDITED_BODY')).toHaveLength(2)
    expect(calls.at(-1)!.tools).toEqual(loadedTools)
    expect(projectMessageLogRecords(records)).toMatchObject({
      loadedToolsetIds: ['scheduled-tasks'],
      loadedSkillNames: ['a']
    })

    enabled.delete('a')
    expect((await run(4)).status).toBe('completed')
    expect(calls.at(-1)!.text).not.toContain('BODY_A')
    expect(calls.at(-1)!.text).not.toContain('EDITED_BODY')
    expect(calls.at(-1)!.text).not.toContain('/skills/a')
    expect(calls.at(-1)!.tools).toEqual(loadedTools)
    expect(JSON.stringify(records)).not.toContain('EDITED_BODY')
    expect(projectMessageLogRecords(records)).toMatchObject({
      loadedToolsetIds: ['scheduled-tasks'],
      loadedSkillNames: []
    })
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
    expect(state.toolsets.loadedToolsetIds).toEqual([
      'browser',
      'scheduled-tasks',
      'kb-retrieval'
    ])
    expect(f.cache.familyToolsets.browser).toBe(original)
    state = await f.loadToolsets(['skill-management'], state)
    expect(state.toolsets.loadedToolsetIds).toEqual([
      'scheduled-tasks',
      'kb-retrieval',
      'skill-management'
    ])
    expect(state.execution.lastToolsetLoadingOutcome).toMatchObject({
      activeToolCount: 21,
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
      activeToolCount: 11,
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
    expect(calls[0].tools).toHaveLength(22)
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
      },
      {
        kind: 'annotation',
        eventType: 'skill_state_updated',
        payload: { loadedSkillNames: ['a'] }
      }
    ])
    expect((await run(1)).status).toBe('completed')
    const projection = projectMessageLogRecords(records)
    expect(calls[0].tools.length).toBeLessThanOrEqual(HUMAN_MAX_ACTIVE_TOOLS)
    expect(projection.loadedToolsetIds).toEqual(['browser', 'scheduled-tasks', 'chat-history'])
    expect(calls[0].tools).toHaveLength(25)
    expect(projection.loadedToolsetIds.length).toBeLessThanOrEqual(ordered.length)
    expect(calls[0].tools).not.toContain('skill_list')
    expect(calls[0].tools).not.toContain('kb_search')
    expect(calls[0].tools).not.toContain('cua_run_code')
    expect(calls[0].tools).not.toContain('delegate_to_subagent')
    expect(calls[0].tools).toContain('read_chat_history')
    expect(calls[0].tools).toContain('scheduled_task_list')
    expect(projection.loadedSkillNames).toEqual(['a'])
    expect(calls[0].system.split('BODY_A')).toHaveLength(2)
    const snapshotCount = () =>
      records.filter(
        ({ entry }) => entry.kind === 'annotation' && entry.eventType === 'toolset_state_updated'
      ).length
    expect(snapshotCount()).toBe(2)
    expect((await run(2)).status).toBe('completed')
    expect(calls[1].tools).toEqual(calls[0].tools)
    expect(projectMessageLogRecords(records).loadedSkillNames).toEqual(['a'])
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
    expect(projectMessageLogRecords(records).loadedSkillNames).toEqual(['a'])
    expect(calls[2].system.split('BODY_A')).toHaveLength(2)
  })

  it('rejects oversized restored instructions instead of silently discarding later skills', () => {
    const f = fixture()
    f.enabled.set('a', 'x'.repeat(MAX_USER_SKILL_BODY_BYTES))
    expect(() => loadCurrentUserSkills(f.ctx, ['a', 'b'])).toThrow(/64 KiB/)
    expect(() => loadCurrentUserSkills(f.ctx, ['a'])).toThrow(/64 KiB/)
    f.enabled.delete('b')
    expect(loadCurrentUserSkills(f.ctx, ['a']).map(({ skill }) => skill.name)).toEqual(['a'])
    expect(loadCurrentUserSkills({ ...f.ctx, userSkillService: undefined }, ['a'])).toEqual([])
  })
})
