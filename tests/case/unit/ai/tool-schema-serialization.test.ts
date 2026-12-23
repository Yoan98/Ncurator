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
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import type { RuntimeToolsetId } from '../../../../src/shared/runtimeCapabilities'
import { HUMAN_MAX_ACTIVE_TOOLS } from '../../../../src/main/services/ai/human/constants'

describe('runtime tool contracts on the model request', () => {
  const scenarios: [boolean, RuntimeToolsetId[], number][] = [
    [false, [], 19],
    [true, [], 15],
    [true, ['browser'], 22],
    [false, ['browser', 'scheduled-tasks'], 30],
    [false, ['skill-management', 'scheduled-tasks'], 25],
    [false, ['browser', 'skill-management'], 28]
  ]
  it.each(scenarios)(
    'serializes object parameters for child=%s, loaded=%j',
    async (isSubagent, loadedToolsetIds, count) => {
      const ctx = {
        workspaceRoots: [],
        partnerId: 'p',
        runId: 'r',
        isSubagent,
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
      expect(names.includes('browser_act')).toBe(loadedToolsetIds.includes('browser'))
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
            'scheduled_task_list',
            'browser_list_tabs'
          ]).toContain(name)
      }
      const fields = (name: string) =>
        definitions.find((d) => d.function.name === name)?.function.parameters.properties
      expect(fields('read_image')?.paths).toMatchObject({ minItems: 1, maxItems: 10 })
      expect(fields('terminal_run')?.workdir).toMatchObject({
        description: expect.stringContaining('用户主目录')
      })
      expect(fields('terminal_run')?.description).toMatchObject({
        description: expect.stringContaining('供用户查看')
      })
      if (!isSubagent) {
        expect(fields('memory')?.action).toMatchObject({
          description: expect.stringMatching(/append.*content.*edit.*edits/)
        })
        expect(fields('delegate_to_subagent')?.agents).toMatchObject({
          items: {
            description: expect.stringMatching(/name.*agentId.*只能/),
            required: ['instruction']
          }
        })
      }
      if (loadedToolsetIds.includes('browser')) {
        expect(fields('browser_scroll')?.direction).toMatchObject({
          description: expect.stringContaining('默认向下')
        })
        expect(fields('browser_scroll')?.percentage).toMatchObject({
          minimum: 1,
          maximum: 200,
          description: expect.stringContaining('默认 80')
        })
        expect(fields('browser_inspect')?.mode).toMatchObject({
          description: expect.stringContaining('actionId')
        })
      }
      expect(renderToolsetCatalog(ctx)).not.toMatch(
        /agent-control|text-file|terminal|kb-retrieval|computer-use/
      )
      const load = definitions.find((d) => d.function.name === 'load_toolset')
      for (const group of ['scheduled-tasks', 'skill-management']) {
        expect(JSON.stringify(load?.function.parameters).includes(group)).toBe(!isSubagent)
        expect(renderToolsetCatalog(ctx).includes(group)).toBe(!isSubagent)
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
        expect(resolveToolSchema(TOOL_SPECS.file_read, ctx)).toBe(TOOL_SPECS.file_read.inputSchema)
      }
    }
  })

  it('rejects three requested groups atomically and evicts only unrequested groups', () => {
    const fit = (existingToolsetIds: RuntimeToolsetId[], requestedToolsetIds: RuntimeToolsetId[]) =>
      fitToolsetIdsToToolBudget({
        existingToolsetIds,
        requestedToolsetIds,
        maxActiveTools: HUMAN_MAX_ACTIVE_TOOLS,
        ...getToolsetAccess({ isSubagent: false }).budget
      })
    expect(fit([], ['browser', 'scheduled-tasks', 'skill-management'])).toMatchObject({
      ok: false,
      activeToolCount: 32
    })
    expect(fit(['browser', 'scheduled-tasks'], ['skill-management'])).toMatchObject({
      ok: true,
      evictedToolsetIds: ['browser'],
      activeToolCount: 25
    })
    expect(fit(['browser', 'scheduled-tasks'], ['browser', 'skill-management'])).toMatchObject({
      ok: true,
      evictedToolsetIds: ['scheduled-tasks'],
      activeToolCount: 28
    })
  })
})
