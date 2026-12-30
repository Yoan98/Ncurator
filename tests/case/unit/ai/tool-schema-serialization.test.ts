import {
  getToolSpec,
  resolveToolSchema,
  TOOL_SPECS
} from '../../../../src/main/services/ai/human/tools/registry'
import { RUNTIME_TOOL_NAMES } from '../../../../src/shared/runtimeCapabilities'
import { ChatOpenAI } from '@langchain/openai'
import { describe, expect, it } from 'vitest'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { buildAvailableTools } from '../../../../src/main/services/ai/human/node/toolsetLoadingNode/toolsetLoader'
import { fitToolsetIdsToToolBudget } from '../../../../src/main/services/ai/human/node/toolsetLoadingNode/toolBudget'
import {
  getToolsetAccess,
  renderToolsetCatalog
} from '../../../../src/main/services/ai/human/toolsets'
import { fitActiveToolsets } from '../../../../src/main/services/ai/human/systemContext'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import type { RuntimeToolsetId } from '../../../../src/shared/runtimeCapabilities'
import type { ChatMessageLogEntry } from '../../../../src/shared/types'
import { HUMAN_MAX_ACTIVE_TOOLS } from '../../../../src/main/services/ai/human/constants'

describe('runtime tool contracts on the model request', () => {
  const enabledPreferences = () => ({ allowAiComputerUse: true, imageGenerationEnabled: true })
  const scenarios: [boolean, RuntimeToolsetId[], number][] = [
    [false, [], 11],
    [true, [], 9],
    [true, ['kb-retrieval'], 11],
    [true, ['kb-retrieval', 'computer-use'], 13],
    [false, ['kb-retrieval', 'scheduled-tasks'], 17],
    [false, ['skill-management', 'scheduled-tasks'], 17],
    [false, ['skill-management'], 13],
    [false, ['kb-retrieval', 'computer-use', 'subagent'], 17]
  ]
  it.each(scenarios)(
    'serializes object parameters for child=%s, loaded=%j',
    async (isSubagent, loadedToolsetIds, count) => {
      const ctx = {
        workspaceRoots: [],
        partnerId: 'p',
        partnerMemory: { get: () => ({ enabled: true }) },
        runId: 'r',
        isSubagent,
        getToolPreferences: enabledPreferences,
        platform: 'macos'
      } as AiRunContext
      const items = buildAvailableTools({
        ctx,
        cache: createHumanRuntimeCache(),
        runId: 'r',
        taskId: 't',
        loadedToolsetIds
      })
      let definitions: {
        function: {
          name: string
          description: string
          parameters: { type: string; properties: Record<string, object> }
        }
      }[] = []
      const model = new ChatOpenAI({
        model: 'local',
        apiKey: 'local',
        useResponsesApi: false,
        maxRetries: 0,
        configuration: {
          baseURL: 'http://127.0.0.1:1/v4',
          fetch: async (_url, req) => {
            definitions = JSON.parse(String(req?.body)).tools
            return Response.json({
              id: 'mock',
              model: 'local',
              object: 'chat.completion',
              created: 1,
              choices: [
                { index: 0, message: { role: 'assistant', content: 'ok' }, finish_reason: 'stop' }
              ]
            })
          }
        }
      })
      await model.bindTools(items).invoke('local test')
      expect(definitions).toHaveLength(count)
      const names = definitions.map((d) => d.function.name)
      expect(new Set(names).size).toBe(count)
      expect(names.some((name) => name.startsWith('browser_'))).toBe(false)
      expect(names).toEqual(
        expect.arrayContaining(['web_fetch', 'web_search', 'file_write', 'file_edit'])
      )
      for (const {
        function: { name, description, parameters }
      } of definitions) {
        expect(description, name).toBe(getToolSpec(name)?.description)
        expect(description.trim().length, name).toBeGreaterThan(0)
        expect(parameters.type, name).toBe('object')
        expect(JSON.stringify(parameters), name).not.toMatch(/"(anyOf|oneOf|allOf|x-constraint)":/)
        if (!Object.keys(parameters.properties).length)
          expect([
            'cua_get_api_reference',
            'list_agent',
            'skill_list',
            'scheduled_task_list'
          ]).toContain(name)
      }
      const fields = (name: string) =>
        definitions.find((d) => d.function.name === name)?.function.parameters.properties
      expect(Object.keys(fields('web_fetch') ?? {})).toEqual(['url'])
      expect(fields('read_image')?.paths).toMatchObject({ minItems: 1, maxItems: 10 })
      expect(fields('terminal_run')?.workdir).toMatchObject({
        description: expect.stringContaining('用户主目录')
      })
      expect(fields('terminal_run')?.description).toMatchObject({
        description: expect.stringContaining('供用户查看')
      })
      if (!isSubagent && loadedToolsetIds.includes('subagent')) {
        expect(fields('delegate_to_subagent')?.agents).toMatchObject({
          items: {
            description: expect.stringMatching(/name.*agentId.*只能/),
            required: ['instruction']
          }
        })
      }
      if (!isSubagent) {
        expect(fields('memory')?.action).toMatchObject({
          description: expect.stringMatching(/append.*content.*edit.*edits/)
        })
      }
      expect(names.includes('delegate_to_subagent')).toBe(
        !isSubagent && loadedToolsetIds.includes('subagent')
      )
      expect(names.includes('kb_search')).toBe(loadedToolsetIds.includes('kb-retrieval'))
      expect(names.includes('cua_run_code')).toBe(loadedToolsetIds.includes('computer-use'))
      expect(JSON.stringify(definitions)).not.toContain('browser_')
      expect(
        resolveToolSchema(TOOL_SPECS.load_toolset, ctx).safeParse({ toolsetNames: ['browser'] })
          .success
      ).toBe(false)
      expect(renderToolsetCatalog(ctx)).not.toMatch(
        /(?:agent-control|text-file|terminal)\b|(?:^|\n)- web\b/
      )
      expect(renderToolsetCatalog(ctx)).toContain('最多同时使用 18 个工具')
      const load = definitions.find((d) => d.function.name === 'load_toolset')
      for (const group of ['scheduled-tasks', 'skill-management', 'subagent']) {
        expect(JSON.stringify(load?.function.parameters).includes(group)).toBe(!isSubagent)
        expect(renderToolsetCatalog(ctx).includes(group)).toBe(!isSubagent)
      }
      for (const group of ['kb-retrieval', 'computer-use']) {
        expect(JSON.stringify(load?.function.parameters).includes(group)).toBe(true)
        expect(renderToolsetCatalog(ctx).includes(group)).toBe(true)
      }
    }
  )
  it('resolves the catalog by role and platform without altering static schemas', () => {
    expect(Object.keys(TOOL_SPECS).sort()).toEqual([...RUNTIME_TOOL_NAMES].sort())
    for (const platform of ['macos', 'windows'] as const) {
      for (const isSubagent of [false, true]) {
        const ctx = { platform, isSubagent }
        const launch = resolveToolSchema(TOOL_SPECS.terminal_run, ctx)
        expect(launch.safeParse({ command: 'pwd', workdir: '/tmp' }).success).toBe(
          platform === 'macos'
        )
        expect(launch.safeParse({ command: 'pwd', workdir: 'C:\\tmp' }).success).toBe(
          platform === 'windows'
        )
        const load = resolveToolSchema(TOOL_SPECS.load_toolset, ctx)
        expect(load.safeParse({ toolsetNames: ['scheduled-tasks'] }).success).toBe(!isSubagent)
        expect(resolveToolSchema(TOOL_SPECS.file_edit, ctx)).toBe(TOOL_SPECS.file_edit.inputSchema)
      }
    }
  })

  it('removes the computer-use group and cached loader choices when the setting changes', async () => {
    let enabled = false
    const updates: ChatMessageLogEntry[] = []
    const ctx = {
      platform: 'macos',
      workspaceRoots: [],
      isSubagent: false,
      getToolPreferences: () => ({ ...enabledPreferences(), allowAiComputerUse: enabled }),
      appendMessageLog: async (entries) => {
        updates.push(...entries)
      }
    } as AiRunContext
    const input = { ctx, cache: createHumanRuntimeCache(), runId: 'r', taskId: 't' }
    const loaded: RuntimeToolsetId[] = ['computer-use', 'image-generation']
    const assertExposure = (enabled: boolean, loadedToolsetIds: RuntimeToolsetId[]) => {
      const tools = buildAvailableTools({ ...input, loadedToolsetIds })
      const loader = tools.find((tool) => tool.name === 'load_toolset')
      expect(loader?.schema.safeParse({ toolsetNames: ['computer-use'] }).success).toBe(enabled)
      expect(loader?.schema.safeParse({ toolsetNames: ['image-generation'] }).success).toBe(false)
      expect(renderToolsetCatalog(ctx).includes('computer-use')).toBe(enabled)
      expect(renderToolsetCatalog(ctx)).not.toContain('image-generation')
      expect(tools.some((tool) => tool.name === 'generate_image')).toBe(false)
      expect(tools.filter((tool) => tool.name.startsWith('cua_'))).toHaveLength(
        enabled && loadedToolsetIds.includes('computer-use') ? 2 : 0
      )
    }
    assertExposure(false, loaded)
    enabled = true
    assertExposure(true, [])
    assertExposure(true, loaded)
    enabled = false
    assertExposure(false, loaded)
    const restored = await fitActiveToolsets(ctx, loaded)
    expect(restored).toEqual([])
    expect(updates).toEqual([
      { kind: 'annotation', eventType: 'toolset_state_updated', payload: { loadedToolsetIds: [] } }
    ])
    enabled = true
    assertExposure(true, restored)
  })

  it('retains the production cap and rejects or evicts atomically at a tighter budget', () => {
    const access = getToolsetAccess({
      isSubagent: false,
      partnerId: 'p',
      getToolPreferences: enabledPreferences,
      partnerMemory: { get: () => ({ enabled: true }) }
    } as AiRunContext)
    const fit = (existingToolsetIds: RuntimeToolsetId[], requestedToolsetIds: RuntimeToolsetId[]) =>
      fitToolsetIdsToToolBudget({
        existingToolsetIds,
        requestedToolsetIds,
        maxActiveTools: 17,
        ...access.budget
      })
    expect(HUMAN_MAX_ACTIVE_TOOLS).toBe(18)
    const full = fitToolsetIdsToToolBudget({
      existingToolsetIds: [],
      requestedToolsetIds: ['kb-retrieval', 'computer-use', 'subagent', 'chat-history'],
      maxActiveTools: HUMAN_MAX_ACTIVE_TOOLS,
      ...access.budget
    })
    expect(full).toMatchObject({ ok: true, activeToolCount: 18 })
    expect(fit([], ['kb-retrieval', 'computer-use', 'scheduled-tasks'])).toMatchObject({
      ok: false,
      activeToolCount: 19,
      requestedToolsetIds: ['kb-retrieval', 'computer-use', 'scheduled-tasks']
    })
    expect(fit([], ['scheduled-tasks', 'skill-management'])).toMatchObject({
      ok: true,
      activeToolCount: 17,
      evictedToolsetIds: []
    })
    expect(
      fit(['kb-retrieval', 'computer-use'], ['scheduled-tasks', 'skill-management'])
    ).toMatchObject({
      ok: true,
      evictedToolsetIds: ['kb-retrieval', 'computer-use'],
      loadedToolsetIds: ['scheduled-tasks', 'skill-management'],
      activeToolCount: 17
    })
    expect(
      fit(['kb-retrieval', 'computer-use', 'subagent'], ['kb-retrieval', 'scheduled-tasks'])
    ).toMatchObject({
      ok: true,
      evictedToolsetIds: ['computer-use', 'subagent'],
      loadedToolsetIds: ['kb-retrieval', 'scheduled-tasks'],
      activeToolCount: 17
    })
  })
})
