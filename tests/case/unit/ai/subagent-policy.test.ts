import { describe, it, expect } from 'vitest'
import { BackgroundTasks } from '../../../../src/main/services/ai/run/BackgroundTasks'
import { assertToolAllowed, isToolAllowed } from '../../../../src/main/services/ai/run/toolPolicy'
import { acquireRunFile, releaseRunFiles } from '../../../../src/main/services/ai/run/fileLease'
import { formatZodErrorForTool } from '../../../../src/main/services/ai/human/shared/schemaError'
import { buildToolFeedback } from '../../../../src/main/services/ai/human/shared/toolFeedback'
import {
  DELEGATE_TO_SUBAGENT_SCHEMA,
  LIST_AGENT_SCHEMA
} from '../../../../src/main/services/ai/human/tools/subagent/toolSchemas'

describe('subagent policy and file leases', () => {
  it('shares three slots per partner and passes a reserved slot on even if cancelled during handoff', async () => {
    const tasks = new BackgroundTasks()
    const acquire = (partner: string, signal = new AbortController().signal) =>
      tasks.acquireSubagentSlot(partner, signal)
    const a = await Promise.all([acquire('a'), acquire('a'), acquire('a')])
    const b = await Promise.all([acquire('b'), acquire('b'), acquire('b')])
    const cancelled = new AbortController()
    const transfer = new AbortController()
    const order: string[] = []
    const waiting = acquire('a', cancelled.signal)
    const next = acquire('a', transfer.signal).then((release) => {
      order.push('next')
      return release
    })
    cancelled.abort()
    expect(await waiting).toBeUndefined()
    b.forEach((release) => release!())
    await Promise.resolve()
    expect(order).toEqual([])
    a[0]!()
    transfer.abort()
    const last = acquire('a').then((release) => {
      order.push('last')
      return release
    })
    a[0]!()
    const handoff = await next
    expect(order).toEqual(['next'])
    handoff!()
    const final = await last
    expect(order).toEqual(['next', 'last'])
    final!()
    a[1]!()
    a[2]!()
  })

  it('denies nested dispatch, questions and scheduled management', () => {
    for (const tool of [
      'delegate_to_subagent',
      'list_agent',
      'ask_user_question',
      'scheduled_task_list',
      'scheduled_task_create',
      'scheduled_task_update',
      'scheduled_task_delete',
      'skill_list',
      'skill_update'
    ]) {
      expect(isToolAllowed({ isSubagent: true }, tool)).toBe(false)
      expect(() => assertToolAllowed({ isSubagent: true }, tool)).toThrow('交回主伙伴')
      expect(isToolAllowed({ isSubagent: false }, tool)).toBe(true)
    }
    expect(isToolAllowed({ isSubagent: true }, 'browser_open')).toBe(false)
    expect(isToolAllowed({ isSubagent: true }, 'terminal_run')).toBe(true)
  })
  it('accepts large batches and guards short names', () => {
    expect(LIST_AGENT_SCHEMA.safeParse({}).success).toBe(true)
    expect(LIST_AGENT_SCHEMA.safeParse({ agentId: 'a' }).success).toBe(false)
    expect(
      DELEGATE_TO_SUBAGENT_SCHEMA.safeParse({ agents: [{ agentId: 'a', instruction: '继续' }] })
        .success
    ).toBe(true)
    expect(
      DELEGATE_TO_SUBAGENT_SCHEMA.safeParse({
        agents: [{ agentId: 'a', name: '海豹', instruction: '继续' }]
      }).success
    ).toBe(false)
    expect(DELEGATE_TO_SUBAGENT_SCHEMA.safeParse({ agents: [] }).success).toBe(false)
    expect(
      DELEGATE_TO_SUBAGENT_SCHEMA.safeParse({
        agents: Array.from({ length: 12 }, () => ({
          name: '海豹',
          instruction: '任务'
        }))
      }).success
    ).toBe(true)
    expect(
      DELEGATE_TO_SUBAGENT_SCHEMA.safeParse({
        agents: [{ name: '  海豹资料核对助手  ', instruction: '任务' }]
      }).success
    ).toBe(true)
    expect(
      DELEGATE_TO_SUBAGENT_SCHEMA.safeParse({
        agents: [{ name: '海豹资料复核对助手', instruction: '任务' }]
      }).success
    ).toBe(false)
  })
  it('holds the entire file session and permits access after disposal', () => {
    acquireRunFile('child-A', '/tmp/subagent-exclusive.docx')
    expect(() => acquireRunFile('child-A', '/tmp/subagent-exclusive.docx')).not.toThrow()
    expect(() => acquireRunFile('child-B', '/tmp/subagent-exclusive.docx')).toThrow('串行处理')
    releaseRunFiles('child-A')
    expect(() => acquireRunFile('child-B', '/tmp/subagent-exclusive.docx')).not.toThrow()
    releaseRunFiles('child-B')
  })
  it('preserves schema diagnostics and execution errors for a mixed selector', () => {
    const args = { agents: [{ name: '海豹', agentId: 'a', instruction: '继续核验' }] }
    const parsed = DELEGATE_TO_SUBAGENT_SCHEMA.safeParse(args)
    if (parsed.success) throw new Error('mixed create/resume selector was accepted')
    const error = formatZodErrorForTool('delegate_to_subagent', parsed.error)
    expect(error).toContain('agents[0]')
    expect(error).toContain('必须且只能提供一个')
    const feedback = buildToolFeedback({
      toolCallId: 'dispatch-failure',
      toolName: 'delegate_to_subagent',
      ok: false,
      errorMessage: '子 agent 不存在或不属于当前伙伴'
    })
    expect(feedback).toMatchObject({ ok: false, error: '子 agent 不存在或不属于当前伙伴' })
  })
})
