import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { SystemMessage } from '@langchain/core/messages'
import { SqliteCore } from '../../../../src/main/services/storage/sqlite/SqliteCore'
import { PartnerMemoryStore } from '../../../../src/main/services/storage/domains/PartnerMemoryStore'
import { refreshSystemContext } from '../../../../src/main/services/ai/human/systemContext'
import { executeToolCall } from '../../../../src/main/services/ai/human/node/handNode/toolExecutor'
import { buildAvailableTools } from '../../../../src/main/services/ai/human/node/toolsetLoadingNode/toolsetLoader'
import { createHumanRuntimeCache } from '../../../../src/main/services/ai/human/node/utils/runtimeCache'
import { buildModelToolResultDelivery } from '../../../../src/main/services/ai/human/shared/modelToolResult'
import { describe, expect, it } from 'vitest'
import {
  buildBrainSystemPrompt,
  buildBrainUserMessage
} from '../../../../src/main/services/ai/human/prompts/brain'
import { createInitialHumanState } from '../../../../src/main/services/ai/human/state/schema'
import type { AiRunContext } from '../../../../src/main/services/ai/types'

const createFakeCtx = (): AiRunContext => {
  const ctx: Partial<AiRunContext> = {
    platform: 'windows',
    runId: 'run-prompt-formatting',
    partnerId: 'partner-prompt-formatting',
    partnerName: '测试伙伴',
    workspaceRoots: ['D:\\workspace'],
    runStartedAt: 0,
    preference: 'default',
    executionPermission: 'review',
    referenceScope: {
      selectedReferences: [],
      attachments: []
    }
  }
  return ctx as AiRunContext
}

const titledSection = (text: string, title: string): string => {
  const tag = `<${title}>\n`
  if (text.includes(tag)) {
    return text.split(tag)[1].split(`\n</${title}>`)[0].trim()
  }
  const marker = `${title}：\n`
  const start = text.indexOf(marker)
  if (start < 0) return ''
  const after = text.slice(start + marker.length)
  const next = after.search(/\n\n[^\n]+：\n/)
  return (next < 0 ? after : after.slice(0, next)).trim()
}

describe('ai unit brain prompt formatting', () => {
  it('sets scope, dependency and completion rules for autonomous work', () => {
    const prompt = buildBrainSystemPrompt({ ctx: createFakeCtx() })
    expect(prompt).toContain('信息足够时立即行动')
    expect(prompt).toContain('避免无实质进展的重复尝试')
    expect(prompt).toContain('存在依赖或操作冲突时，等待前一步完成后再执行')
    expect(prompt).toContain('确认用户诉求已满足后，停止调用工具')
  })

  it('places the tagged toolset catalog below memory and the loaded skills below the catalog', () => {
    const ctx = createFakeCtx()
    const loaded = {
      skill: { name: 'weekly-report', description: '整理周报时使用。' },
      body: '# 周报规范\n先给结论，再列进展和风险。',
      resourceBase: '/skills/weekly-report'
    }
    ctx.userSkillService = {
      getRootDirectory: () => '/skills',
      listEnabled: () => [loaded.skill],
      loadEnabled: () => loaded
    }
    ctx.partnerMemory = {
      get: (partnerId) => ({
        partnerId,
        enabled: true,
        global: { confirmed: '表达简洁。', revision: 1 },
        partner: { confirmed: '持续开发桌面端。', draft: null, revision: 1 }
      }),
      propose: () => undefined
    }
    const system = buildBrainSystemPrompt({ ctx, loadedSkills: [loaded] })
    const catalogStart = system.indexOf('<工具组目录>')
    const catalogEnd = system.indexOf('</工具组目录>')
    expect(catalogStart).toBeGreaterThan(system.indexOf('</长期记忆>'))
    expect(catalogEnd).toBeGreaterThan(catalogStart)
    expect(system.indexOf('可用 skill：')).toBeGreaterThan(catalogEnd)
    expect(system.indexOf('<skill\n')).toBeGreaterThan(catalogEnd)
    expect(system.slice(catalogStart, catalogEnd)).not.toContain('agent-control')
    expect(system.slice(catalogStart, catalogEnd)).toContain('browser')
    expect(system.slice(catalogStart, catalogEnd)).not.toContain(loaded.body)
    expect(system.endsWith('</skill目录>')).toBe(true)
    expect(system.match(/<工具组目录>/g)).toHaveLength(1)
    expect(system).not.toContain('工具组目录：')
    expect(system).not.toContain('技能')
    expect(system.indexOf('<skill目录>')).toBeGreaterThan(catalogEnd)
    expect(system.match(/<skill目录>/g)).toHaveLength(1)
  })

  it('keeps engine commands and document write rules in one dedicated system section', () => {
    const system = buildBrainSystemPrompt({ ctx: createFakeCtx() })
    const engines = titledSection(system, '内置引擎')
    const catalog = titledSection(system, '工具组目录')
    expect(system.match(/<内置引擎>/g)).toHaveLength(1)
    expect(system.indexOf('<内置引擎>')).toBeGreaterThan(system.indexOf('计算规则：'))
    expect(system.indexOf('</内置引擎>')).toBeLessThan(system.indexOf('计划规则：'))
    for (const name of ['word', 'excel', 'ppt', 'pdf', 'drawing', 'video']) {
      expect(system.split('ncurator-' + name)).toHaveLength(2)
      expect(engines).toContain('ncurator-' + name)
      expect(catalog).not.toContain('ncurator-' + name)
    }
    expect(catalog).not.toMatch(/(?:docx|ppt|excel|pdf)-(?:read|write)/)
    expect(system).not.toContain('excel_edit')
    expect(engines).toContain(
      'ncurator-pdf\n使用要求：\n- 创建、读取、编辑或预览 Word、Excel、PPT 和 PDF 文档时，必须使用对应的文档引擎。'
    )
    expect(engines).toContain('所有文档写入必须通过对应引擎的 SDK 完成。')
    expect(engines).toContain('使用 SDK 打开原文件并通过 save() 原位保存。')
    expect(engines).toContain('新建或另存文档使用 saveAs(path)。')
    expect(engines).toContain('使用 <命令> --help 查看用法')
  })

  it('refreshes only enabled confirmed memories before the next inference in the same run', async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-memory-prompt-'))
    const sqlite = new SqliteCore(path.join(directory, 'app.sqlite'))
    try {
      sqlite.initialize()
      const ctx = createFakeCtx()
      sqlite
        .prepare(
          'INSERT INTO partner (id,name,avatar_shape,avatar_color,created_at,updated_at,last_viewed_at) VALUES (?, ?, ?, ?, 1,1,1)'
        )
        .run(ctx.partnerId, ctx.partnerName, 'circle', 'blue')
      const memory = new PartnerMemoryStore(sqlite)
      ctx.partnerMemory = memory
      ctx.checkCancelled = () => {}
      ctx.sendEvent = () => {}
      memory.update({
        partnerId: ctx.partnerId,
        scope: 'global',
        action: 'write',
        revision: 0,
        content: '只写简体中文'
      })
      memory.propose(ctx.partnerId, { action: 'append', content: '正在开发桌面应用' })
      const cache = createHumanRuntimeCache()
      const tools = { ctx, cache, runId: ctx.runId, taskId: 'memory-task', loadedToolsetIds: [] }
      const toolNames = () => buildAvailableTools(tools).map((tool) => tool.name)
      const enabledNames = toolNames()
      expect(enabledNames).toContain('memory')
      cache.messages = [new SystemMessage(buildBrainSystemPrompt({ ctx }))]
      const state = createInitialHumanState({ taskId: 'memory-task', userInput: '继续' })
      await refreshSystemContext({ ctx, cache, state })
      expect(String(cache.messages[0].content)).toContain('只写简体中文')
      expect(String(cache.messages[0].content)).not.toContain('正在开发桌面应用')
      const partner = memory.get(ctx.partnerId).partner
      memory.update({
        partnerId: ctx.partnerId,
        scope: 'partner',
        revision: partner.revision,
        action: 'accept'
      })
      await refreshSystemContext({ ctx, cache, state })
      const confirmedSystem = String(cache.messages[0].content)
      expect(confirmedSystem).toContain('<长期记忆>')
      expect(confirmedSystem).toContain('只写简体中文\n</关于用户>')
      expect(confirmedSystem).toContain('正在开发桌面应用\n</长期记忆>')
      expect(confirmedSystem).toContain('主动通过使用 memory工具')
      const subagent = { ...ctx, isSubagent: true }
      expect(buildBrainSystemPrompt({ ctx: subagent })).not.toContain('主动通过使用 memory工具')
      memory.update({
        partnerId: ctx.partnerId,
        scope: 'global',
        action: 'write',
        revision: 1,
        content: '用中文回答'
      })
      await refreshSystemContext({ ctx, cache, state })
      const updatedSystem = String(cache.messages[0].content)
      expect(updatedSystem).toContain('用中文回答')
      expect(updatedSystem).not.toContain('只写简体中文')
      expect(updatedSystem).toContain('正在开发桌面应用')
      await refreshSystemContext({ ctx, cache, state })
      expect(String(cache.messages[0].content)).toBe(updatedSystem)
      memory.setEnabled(ctx.partnerId, false)
      await refreshSystemContext({ ctx, cache, state })
      expect(String(cache.messages[0].content)).not.toContain('<关于用户>')
      expect(String(cache.messages[0].content)).not.toContain('正在开发桌面应用')
      expect(String(cache.messages[0].content)).not.toContain('<长期记忆>')
      expect(toolNames()).toEqual(enabledNames)
      const snapshot = memory.get(ctx.partnerId)
      const call = {
        ...tools,
        toolName: 'memory',
        toolCallId: 'disabled-memory',
        args: { action: 'append', content: '不应保存' }
      }
      const result = await executeToolCall(call)
      expect(await buildModelToolResultDelivery({ ...call, result })).toEqual({
        ok: false,
        content: '用户未开启当前伙伴的长期记忆。'
      })
      expect(memory.get(ctx.partnerId)).toEqual(snapshot)
      expect(
        buildAvailableTools({
          ...tools,
          ctx: { ...ctx, isSubagent: true },
          cache: createHumanRuntimeCache()
        }).some((tool) => tool.name === 'memory')
      ).toBe(false)
      memory.setEnabled(ctx.partnerId, true)
      await refreshSystemContext({ ctx, cache, state })
      expect(toolNames()).toEqual(enabledNames)
      expect(String(cache.messages[0].content)).toContain('用中文回答\n</关于用户>')
    } finally {
      sqlite.close()
      await fs.rm(directory, { recursive: true, force: true })
    }
  })

  it('uses the current partner name and keeps workspace roots out of the stable system prompt', () => {
    const ctx = createFakeCtx()
    const system = buildBrainSystemPrompt({ ctx })
    const renamed = buildBrainSystemPrompt({ ctx: { ...ctx, partnerName: '另一伙伴' } })
    expect(system).toContain(ctx.partnerName)
    expect(renamed).toContain('另一伙伴')
    expect(renamed).not.toContain(ctx.partnerName)
    expect(system).toContain('操作系统：Windows')
    expect(system).toContain('<本机信息与文件约定>')
    expect(system).toContain('skill 目录：')
    expect(system).toContain('name: weekly-report')
    expect(system).not.toContain('runtime_paths.')
    expect(system).not.toContain(ctx.workspaceRoots[0])
    const state = createInitialHumanState({ taskId: 'task-prompt', userInput: '继续处理任务' })
    const user = buildBrainUserMessage({ state, ctx })
    expect(user).toContain(ctx.workspaceRoots[0])
    expect(user).toContain('继续处理任务')
  })

  it('omits empty preference, workspace roots and reference scope from the user message', () => {
    const state = createInitialHumanState({
      taskId: 'task-prompt-formatting',
      userInput: '继续处理任务'
    })
    const emptyCtx = {
      ...createFakeCtx(),
      workspaceRoots: []
    } as AiRunContext
    const emptyUser = buildBrainUserMessage({ state, ctx: emptyCtx })

    expect(emptyUser).toContain('<用户诉求>')
    expect(emptyUser).toContain('继续处理任务')
    expect(emptyUser).not.toContain('<偏好>')
    expect(emptyUser).not.toContain('<默认用户工作区>')
    expect(emptyUser).not.toContain('<用户@的资源>')
    expect(emptyUser).not.toContain('<用户添加的附件>')
    expect(emptyUser).toContain('<当前时间>')
    expect(emptyUser).toContain('时区：')
    expect(emptyUser).toContain('本地时间：')
    expect(emptyUser).not.toContain('<active_state>')
  })

  it('renders non-default preference, workspace roots and reference scope when present', () => {
    const state = createInitialHumanState({
      taskId: 'task-prompt-formatting',
      userInput: '继续处理任务'
    })
    const ctx = {
      ...createFakeCtx(),
      preference: 'local_sources_relaxed',
      referenceScope: {
        selectedReferences: [
          {
            kind: 'file',
            workspaceId: 'workspace-1',
            nodeId: 'node-1',
            name: 'note.md',
            relativePath: 'note.md',
            absolutePath: 'D:\\workspace\\note.md',
            kbAvailability: 'indexed',
            kbDocumentIds: ['doc-1']
          }
        ],
        attachments: []
      }
    } as AiRunContext
    const user = buildBrainUserMessage({ state, ctx })

    expect(titledSection(user, '偏好').length).toBeGreaterThan(0)
    expect(user).toContain('<默认用户工作区>')
    expect(user).toContain('<用户@的资源>')
    expect(user).toContain('note.md')
    expect(user).toContain('D:\\workspace\\note.md')
    expect(user).toContain('知识库文档ID：doc-1')
    expect(user).not.toContain('<用户添加的附件>')
    expect(user).not.toContain('当前没有用户显式指定的参考范围')
    expect(user).not.toContain('当前没有用户添加的附件')
  })

  it('omits memory and active_state even if toolsets and plan exist', () => {
    const state = createInitialHumanState({
      taskId: 'task-prompt-formatting',
      userInput: '继续处理任务'
    })
    state.memory.plan = [{ title: '整理资料', status: 'done' }]
    state.toolsets.loadedToolsetIds = ['scheduled-tasks']
    const user = buildBrainUserMessage({ state, ctx: createFakeCtx() })
    expect(user).not.toContain('<active_state>')
    expect(user).not.toContain('<memory>')
    expect(user).not.toContain('整理资料')
    expect(user).not.toContain('scheduled-tasks')
  })
})
