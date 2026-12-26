import { MEMORY_SCHEMA } from '../../../../src/main/services/ai/human/tools/agentControl/toolSchemas'
import { describe, expect, it, vi } from 'vitest'
import { getToolFamilyDefinition } from '../../../../src/main/services/ai/human/tools'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import { buildModelToolResultDelivery } from '../../../../src/main/services/ai/human/shared/modelToolResult'
import { SKILL_UPDATE_SCHEMA } from '../../../../src/main/services/ai/human/tools/skillManagement/toolSchemas'
import { isToolAllowed } from '../../../../src/main/services/ai/run/toolPolicy'
import {
  getEffectiveLoadedToolsetIds,
  loadableToolsets,
  renderToolsetCatalog,
  getToolsetDefinition,
  listBuiltinToolsetDefinitions,
  listExternalToolsetDefinitions
} from '../../../../src/main/services/ai/human/toolsets'
import {
  SCHEDULED_TASK_CREATE_SCHEMA,
  SCHEDULED_TASK_UPDATE_SCHEMA,
  SCHEDULED_TASK_DELETE_SCHEMA,
  SCHEDULED_TASK_LIST_SCHEMA
} from '../../../../src/main/services/ai/human/tools/scheduledTasks/toolSchemas'

describe('ai unit runtime toolset contract', () => {
  it('exposes only incremental memory writes as a builtin main-agent tool and returns immediately', async () => {
    expect(getToolsetDefinition('agent-control')).toMatchObject({
      source: 'builtin',
      toolNames: expect.arrayContaining(['memory'])
    })
    expect(isToolAllowed({ isSubagent: true }, 'memory')).toBe(false)
    expect(
      MEMORY_SCHEMA.safeParse({
        action: 'append',
        content: '项目目标'
      }).success
    ).toBe(true)
    expect(
      MEMORY_SCHEMA.safeParse({
        action: 'edit',
        edits: [{ oldText: '简短', newText: '' }]
      }).success
    ).toBe(true)
    for (const args of [
      { scope: 'global', action: 'append', content: '无效' },
      { category: 'project_background', action: 'append', content: '无效' },
      { action: 'read' },
      { action: 'rewrite', content: '无效' },
      { action: 'append' },
      { action: 'append', content: 'test', edits: [{ oldText: 'old', newText: 'new' }] },
      { action: 'edit', content: 'test', edits: [{ oldText: 'old', newText: 'new' }] },
      { action: 'edit', edits: [] }
    ])
      expect(MEMORY_SCHEMA.safeParse(args).success).toBe(false)
    const result = await buildModelToolResultDelivery({
      ctx: { platform: 'macos' } as AiRunContext,
      toolCallId: 'memory-write',
      args: { action: 'append', content: '项目目标' },
      result: { toolName: 'memory', ok: true, data: {} }
    })
    expect(result).toEqual({ ok: true, content: '修改已提交，待用户确认。' })

    const propose = vi.fn()
    const ctx = {
      runId: 'memory-run',
      partnerId: 'memory-partner',
      isSubagent: false,
      checkCancelled: vi.fn(),
      sendEvent: vi.fn(),
      partnerMemory: { propose }
    } as Partial<AiRunContext> as AiRunContext
    const tools = getToolFamilyDefinition('agent-control').buildTools({
      ctx,
      cache: createHumanRuntimeCache(),
      runId: ctx.runId,
      partnerId: ctx.partnerId,
      taskId: 'memory-task'
    })
    const memory = tools.find((tool) => tool.name === 'memory')
    if (!memory) throw new Error('agent-control must build the memory tool')
    const args = { action: 'append', content: '项目目标' }
    expect(await memory.invoke(args)).toEqual({})
    expect(propose).toHaveBeenCalledWith(ctx.partnerId, args)

    ctx.sideChat = true
    ctx.partnerOwnerId = 'shared-owner'
    expect(isToolAllowed(ctx, 'memory')).toBe(true)
    await memory.invoke(args)
    expect(propose).toHaveBeenLastCalledWith('shared-owner', args)
    const edit = { action: 'edit', edits: [{ oldText: '旧', newText: '新' }] }
    await memory.invoke(edit)
    expect(propose).toHaveBeenLastCalledWith('shared-owner', edit)
    expect(isToolAllowed({ ...ctx, isSubagent: true }, 'memory')).toBe(false)
    expect(loadableToolsets(ctx)).toEqual(
      loadableToolsets({ isSubagent: false }).filter((name) => name !== 'chat-history')
    )
  })

  it('keeps skill management minimal and restricted to the main partner', () => {
    expect(getToolsetDefinition('agent-control').toolNames).not.toContain('skill_update')
    expect(getToolsetDefinition('skill-management')).toMatchObject({
      source: 'external',
      toolNames: ['skill_list', 'skill_update']
    })
    for (const input of [
      { skills: [{ name: 'weekly-report', enabled: true }] },
      {
        skills: [
          { name: 'weekly-report', enabled: false },
          { name: 'writing-style', enabled: true }
        ]
      }
    ])
      expect(SKILL_UPDATE_SCHEMA.safeParse(input).success).toBe(true)
    for (const input of [
      {},
      { name: 'weekly-report' },
      { name: 'weekly-report', enabled: true },
      { action: 'list', name: 'weekly-report' },
      { skills: [] },
      { skills: [{ name: '../escape', enabled: true }] },
      { skills: [{ name: 'weekly-report' }] },
      { skills: [{ name: 'weekly-report', enabled: true, partnerId: 'other' }] },
      {
        skills: [
          { name: 'weekly-report', enabled: false },
          { name: 'weekly-report', enabled: true }
        ]
      }
    ])
      expect(SKILL_UPDATE_SCHEMA.safeParse(input).success).toBe(false)
    expect(isToolAllowed({ isSubagent: true }, 'skill_update')).toBe(false)
    expect(isToolAllowed({ isSubagent: false }, 'skill_update')).toBe(true)
  })

  it('delivers the affected Chinese partner names and validation reason to the model', async () => {
    const error = 'Skill instructions exceed 64 KiB for: 周报伙伴、复核伙伴'
    const delivered = await buildModelToolResultDelivery({
      ctx: { platform: 'macos' } as AiRunContext,
      toolCallId: 'sync-budget-error',
      args: { skills: [{ name: 'weekly-report', enabled: true }] },
      result: { toolName: 'skill_update', ok: false, data: { error } }
    })
    expect(delivered).toEqual({ ok: false, content: error })
  })

  it('renders list entries without a heading and mutation as a plain confirmation', async () => {
    const ctx = { platform: 'macos' } as AiRunContext
    const list = await buildModelToolResultDelivery({
      ctx,
      toolCallId: 'list',
      args: {},
      result: {
        toolName: 'skill_list',
        ok: true,
        data: [
          { name: 'weekly-report', enabled: true },
          { name: 'writing-style', enabled: false }
        ]
      }
    })
    expect(list.content).toBe('- weekly-report：已启用\n- writing-style：未启用')
    const updated = await buildModelToolResultDelivery({
      ctx,
      toolCallId: 'update',
      args: { skills: [{ name: 'weekly-report', enabled: true }] },
      result: { toolName: 'skill_update', ok: true, data: {} }
    })
    expect(updated.content).toBe('修改成功。')
  })

  it('rejects direct invocation of graph-owned tools instead of reporting false success', async () => {
    const ctx = { runId: 'r', partnerId: 'p', isSubagent: false, platform: 'macos' } as AiRunContext
    const tools = getToolFamilyDefinition('agent-control').buildTools({
      ctx,
      cache: createHumanRuntimeCache(),
      runId: ctx.runId,
      partnerId: ctx.partnerId,
      taskId: 't'
    })
    const calls = {
      load_toolset: { toolsetNames: ['browser'] },
      load_skill: { skillNames: ['weekly-report'] },
      update_plan: { plan: [{ title: '核对输入', status: 'todo' }] },
      ask_user_question: { questions: [{ question: '需要哪种格式？' }] }
    }
    for (const [name, args] of Object.entries(calls)) {
      const tool = tools.find((item) => item.name === name)
      if (!tool) throw new Error(name)
      await expect(tool.invoke(args)).rejects.toThrow('必须由专用节点执行')
    }
  })

  it('exposes one on-demand history reader exclusively to the main partner chat', () => {
    const ctx = { isSubagent: false }
    expect(getToolsetDefinition('chat-history').toolNames).toEqual(['read_chat_history'])
    expect(loadableToolsets(ctx)).toContain('chat-history')
    expect(renderToolsetCatalog(ctx)).toContain(
      'chat-history（1 个工具）：回查当前伙伴以往的对话原文。'
    )
    for (const restricted of [{ isSubagent: true }, { ...ctx, sideChat: true }]) {
      expect(isToolAllowed(restricted, 'read_chat_history')).toBe(false)
      expect(loadableToolsets(restricted)).not.toContain('chat-history')
      expect(renderToolsetCatalog(restricted)).not.toContain('chat-history')
    }
  })

  it('exposes builtin toolsets', () => {
    expect(listBuiltinToolsetDefinitions().map((definition) => definition.toolsetId)).toEqual([
      'terminal',
      'text-file',
      'web',
      'agent-control'
    ])
    expect(listExternalToolsetDefinitions().map((definition) => definition.toolsetId)).toEqual([
      'kb-retrieval',
      'computer-use',
      'subagent',
      'browser',
      'scheduled-tasks',
      'skill-management',
      'chat-history'
    ])
  })

  it('does not restore removed toolsets or register terminal engines as tools', () => {
    const tools = [...listBuiltinToolsetDefinitions(), ...listExternalToolsetDefinitions()].flatMap(
      (group) => group.toolNames
    )
    expect(tools.filter((name) => /^(?:docx_|ppt_|excel_|pdf_|ncurator-)/.test(name))).toEqual([])
  })

  it('separates scheduled task operations and rejects ambiguous inputs', () => {
    expect(getToolsetDefinition('scheduled-tasks').toolNames).toEqual([
      'scheduled_task_list',
      'scheduled_task_create',
      'scheduled_task_update',
      'scheduled_task_delete'
    ])
    const base = { name: '晨报', description: '整理今天的安排', day: 'daily', timeOfDay: '09:00' }
    for (const day of ['daily', 'monday', 'sunday'])
      expect(SCHEDULED_TASK_CREATE_SCHEMA.safeParse({ ...base, day }).success).toBe(true)
    for (const invalid of [
      { timeOfDay: '9:00' },
      { day: 'weekly' },
      { weekday: 1 },
      { enabled: false }
    ])
      expect(SCHEDULED_TASK_CREATE_SCHEMA.safeParse({ ...base, ...invalid }).success).toBe(false)
    expect(SCHEDULED_TASK_UPDATE_SCHEMA.safeParse({ id: 'task-1' }).success).toBe(false)
    expect(SCHEDULED_TASK_UPDATE_SCHEMA.safeParse({ id: 'task-1', enabled: false }).success).toBe(
      true
    )
    expect(SCHEDULED_TASK_DELETE_SCHEMA.safeParse({ id: 'task-1' }).success).toBe(true)
    expect(SCHEDULED_TASK_LIST_SCHEMA.safeParse({ unexpected: true }).success).toBe(false)
  })
  it('includes builtin toolsets in effective toolsets before any external loading', () => {
    expect(getEffectiveLoadedToolsetIds([])).toEqual([
      'terminal',
      'text-file',
      'web',
      'agent-control'
    ])
    expect(getEffectiveLoadedToolsetIds(['subagent'])).toEqual([
      'terminal',
      'text-file',
      'web',
      'agent-control',
      'subagent'
    ])
  })
})
