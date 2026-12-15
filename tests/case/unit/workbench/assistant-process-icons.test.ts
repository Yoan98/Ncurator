import { describe, it, expect } from 'vitest'
import {
  getAssistantToolItemCopy,
  getToolDisplayInput,
  getToolDisplayStatus
} from '../../../../src/shared/assistantToolCopy'
import { activityRows, resolveItemIconKind } from '../../../../src/shared/assistantExecutionSummary'

type ToolName = NonNullable<Parameters<typeof resolveItemIconKind>[0]['toolName']>
describe('assistant process icons and latest action', () => {
  it('separates loading categories and preserves names, partial failures and resolved management names', () => {
    const skill = getToolDisplayInput(
      'load_skill',
      {},
      {
        requestedSkillNames: ['weekly-report', 'missing'],
        loadedSkillNames: ['weekly-report'],
        skippedDuplicateSkillNames: [],
        unavailableSkills: [{ name: 'missing', error: 'Unavailable' }]
      }
    )
    expect(getToolDisplayStatus(skill, 'completed')).toBe('partial_failed')
    expect(getAssistantToolItemCopy('load_skill', 'partial_failed', skill).headerShort).toBe(
      '加载 weekly-report、missing'
    )
    expect(
      getAssistantToolItemCopy('load_skill', 'partial_failed', skill)
        .detail.map((item) => item.text)
        .join('')
    ).toContain('missing：Unavailable')
    expect(resolveItemIconKind({ toolName: 'load_skill' })).toBe('skill_loading')
    expect(
      getAssistantToolItemCopy('load_toolset', 'completed', { toolsetNames: ['docx-read'] })
        .headerShort
    ).toBe('加载 docx 阅读器')
    expect(
      getAssistantToolItemCopy('load_toolset', 'completed', {
        toolsetNames: ['skill-management']
      }).headerShort
    ).toBe('加载 skill 管理')
    expect(
      getAssistantToolItemCopy('skill_config', 'completed', {
        action: 'update',
        skills: [{ name: 'weekly-report', enabled: true }]
      }).headerShort
    ).toBe('更新 skill 配置')
    expect(
      getAssistantToolItemCopy('skill_config', 'completed', { action: 'list' }).headerShort
    ).toBe('查看 skill 配置')
  })
  it('uses semantic icons for single-tool activities', () => {
    expect(resolveItemIconKind({ toolName: 'docx_read_outline' })).toBe('document')
    expect(resolveItemIconKind({ toolName: 'docx_content_edit' })).toBe('edit')
    expect(resolveItemIconKind({ toolName: 'excel_read' })).toBe('document')
    expect(resolveItemIconKind({ toolName: 'excel_edit' })).toBe('edit')
    expect(resolveItemIconKind({ toolName: 'ppt_read_outline' })).toBe('document')
    expect(resolveItemIconKind({ toolName: 'ppt_search' })).toBe('search')
    expect(resolveItemIconKind({ toolName: 'ppt_edit' })).toBe('edit')
    expect(resolveItemIconKind({ toolName: 'load_toolset' })).toBe('toolset_loading')
    expect(resolveItemIconKind({ toolName: 'ask_user_question' })).toBe('question')
  })

  it('shows the latest desktop description verbatim and each earlier call exactly once', () => {
    const descriptions = ['检查窗口标题', '查看编辑区域', '保存目标文档']
    const groups = descriptions.map((description, i) => ({
      items: [{ createdAt: i, toolName: 'cua_run_code' as const, input: { description } }]
    }))
    const rows = activityRows(groups)
    expect(rows.map((row) => row.item.input.description)).toEqual([...descriptions].reverse())
    for (const { item } of rows) {
      for (const status of ['running', 'completed', 'failed'] as const) {
        expect(getAssistantToolItemCopy(item.toolName, status, item.input).detail).toEqual([
          { text: item.input.description, param: true }
        ])
      }
    }
  })
  it('provides dedicated icons for desktop, image generation and task tools', () => {
    expect(
      [
        'cua_run_code',
        'cua_get_api_reference',
        'generate_image',
        'memory',
        'list_agent',
        'update_plan',
        'scheduled_task_action',
        'scheduled_task_list',
        'skill_config',
        'file_search'
      ].map((name) => resolveItemIconKind({ toolName: name as ToolName }))
    ).toEqual([
      'computer',
      'computer',
      'generate',
      'memory',
      'agent',
      'plan',
      'schedule',
      'schedule',
      'config',
      'search'
    ])
  })

  it('preserves the individual icon for each action, including actions from the same tool', () => {
    const actions = ['navigate', 'observe', 'act', 'extract', 'screenshot', 'scroll', 'list_tabs']
    expect(
      actions.map((action) => resolveItemIconKind({ toolName: 'browser_use', input: { action } }))
    ).toEqual(['web', 'eye', 'browser', 'extract', 'camera', 'scroll', 'window'])
    expect(resolveItemIconKind({ toolName: 'browser_use', headerShortText: '打开网页' })).toBe(
      'web'
    )
    expect(resolveItemIconKind({ toolName: 'web_search', input: { type: 'search' } })).toBe(
      'search'
    )
    expect(resolveItemIconKind({ toolName: 'web_search', input: { type: 'fetch' } })).toBe('fetch')
    expect(resolveItemIconKind({ toolName: 'read_image' })).toBe('image')
  })
})
