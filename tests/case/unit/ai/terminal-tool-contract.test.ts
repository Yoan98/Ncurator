import os from 'node:os'
import { resolveTerminalWorkdir } from '../../../../src/main/services/ai/human/tools/terminal/workingDirectory'
import { formatZodErrorForTool } from '../../../../src/main/services/ai/human/shared/schemaError'
import { describe, expect, it } from 'vitest'
import { toJSONSchema } from 'zod/v4'
import {
  renderTerminalReadModelResult,
  renderTerminalRunModelError,
  renderTerminalRunModelResult,
  renderTerminalStopModelResult
} from '../../../../src/main/services/ai/human/shared/modelToolResultRenderers'
import { TOOLSET_DEFINITIONS } from '../../../../src/main/services/ai/human/toolsets'
import {
  getTerminalRunSchema,
  TERMINAL_READ_SCHEMA,
  TERMINAL_RUN_SCHEMA,
  TERMINAL_STOP_SCHEMA
} from '../../../../src/main/services/ai/human/tools/terminal/toolSchemas'
import { TERMINAL_MAX_WATCH_SECONDS } from '../../../../src/main/services/ai/human/tools/terminal/terminalConstants'
import { TERMINAL_TOOL_SPECS } from '../../../../src/main/services/ai/human/tools/terminal/toolSpecs'
import {
  mapTerminalReadStatus,
  mapTerminalRunStatus
} from '../../../../src/main/services/ai/human/tools/terminal/terminalToolStatus'

describe('ai unit terminal tool contract', () => {
  it('binds all tools to the terminal toolset', () => {
    expect(TERMINAL_TOOL_SPECS.map((spec) => spec.name)).toEqual([
      'terminal_run',
      'terminal_read',
      'terminal_stop'
    ])
    expect(TOOLSET_DEFINITIONS.terminal.toolNames).toEqual([
      'terminal_run',
      'terminal_read',
      'terminal_stop'
    ])
    TERMINAL_TOOL_SPECS.forEach((spec) => {
      expect(spec.toolsetIds).toEqual(['terminal'])
      expect(spec.familyId).toBe('terminal')
      expect(typeof spec.modelResult.renderSuccess).toBe('function')
    })
  })

  it('requires only a nonblank command and validates optional execution fields', () => {
    const parse = (args: Record<string, string | number>) => TERMINAL_RUN_SCHEMA.safeParse(args)
    expect(parse({ command: 'pwd' }).success).toBe(true)
    expect(parse({ command: 'pwd', explanation: 'ignored' }).data).toEqual({ command: 'pwd' })
    expect(parse({ command: 'pwd', description: '查看目录', workdir: os.homedir() }).success).toBe(
      true
    )
    expect(parse({ description: '说明' }).success).toBe(false)
    expect(parse({ command: '   ' }).success).toBe(false)
    expect(parse({ command: 'pwd', workdir: '  ' }).success).toBe(false)
    expect(parse({ command: 'pwd', maxWaitSeconds: -1 }).success).toBe(false)
    expect(parse({ command: 'pwd', description: 1 }).success).toBe(false)
  })

  it('requires a fully qualified workdir before execution on both platforms', () => {
    expect(resolveTerminalWorkdir()).toBe(os.homedir())
    for (const platform of ['macos', 'windows'] as const) {
      const schema = getTerminalRunSchema(platform)
      const parse = (workdir: string) => schema.safeParse({ command: 'pwd', workdir })
      for (const relative of ['.', '..', './nested', 'nested', '~/work', 'C:relative']) {
        const result = parse(relative)
        if (result.success) throw new Error(`unexpected relative path: ${relative}`)
        const message = formatZodErrorForTool('terminal_run', result.error)
        expect(message).toContain(`- workdir: 必须是绝对路径，收到 ${JSON.stringify(relative)}`)
      }
      expect(parse('/用户/test dir').success).toBe(platform === 'macos')
      expect(parse('C:\\用户\\test dir').success).toBe(platform === 'windows')
      expect(parse('\\\\server\\share\\folder').success).toBe(platform === 'windows')
      expect(parse('\\relative-to-drive').success).toBe(false)
    }
  })

  it('accepts only 0 to 600 whole seconds for terminal_read', () => {
    for (const maxWaitSeconds of [0, 1, 600, -1, 0.1, 601]) {
      expect(TERMINAL_READ_SCHEMA.safeParse({ terminalId: 't', maxWaitSeconds }).success).toBe(
        [0, 1, 600].includes(maxWaitSeconds)
      )
    }
  })

  it('accepts integer maxWaitSeconds and rejects fractions', () => {
    expect(
      TERMINAL_RUN_SCHEMA.safeParse({
        command: 'sleep 40; echo done',
        description: '等待页面就绪',
        maxWaitSeconds: 40
      }).success
    ).toBe(true)
    expect(
      TERMINAL_RUN_SCHEMA.safeParse({
        command: 'pwd',
        description: '查看当前目录',
        maxWaitSeconds: 1.5
      }).success
    ).toBe(false)
  })

  it('caps maxWaitSeconds at the watch limit and rejects anything longer', () => {
    const call = (maxWaitSeconds: number) =>
      TERMINAL_RUN_SCHEMA.safeParse({
        command: 'npm run build',
        description: '构建项目',
        maxWaitSeconds
      })
    // 上限本身就是合法值，超出一秒即拒绝，由模型改在范围内重试。
    expect(TERMINAL_MAX_WATCH_SECONDS).toBe(120)
    expect(call(TERMINAL_MAX_WATCH_SECONDS).success).toBe(true)
    expect(call(TERMINAL_MAX_WATCH_SECONDS + 1).success).toBe(false)
    expect(call(600).success).toBe(false)
    // 省略时仍可用，交给默认盯守时长。
    expect(TERMINAL_RUN_SCHEMA.safeParse({ command: 'pwd', description: '查看目录' }).success).toBe(
      true
    )
  })

  it('tells the model the upper bound and that the command keeps running', () => {
    const schema = toJSONSchema(TERMINAL_RUN_SCHEMA) as {
      properties: { maxWaitSeconds: { description?: string; maximum?: number } }
    }
    const { description, maximum } = schema.properties.maxWaitSeconds
    // JSON Schema 里也要带上限，模型才能提前知道边界。
    expect(maximum).toBe(TERMINAL_MAX_WATCH_SECONDS)
    expect(description).toContain(String(TERMINAL_MAX_WATCH_SECONDS))
    expect(description).toContain('命令继续执行')
  })

  it('documents the watch window and the continuation path on maxWaitSeconds', () => {
    const schema = toJSONSchema(TERMINAL_RUN_SCHEMA) as {
      properties: { maxWaitSeconds: { description?: string } }
    }
    const description = schema.properties.maxWaitSeconds.description || ''
    // 描述只说明「本次调用盯多久、到点不中断命令」，具体续接方式见 terminal_read。
    expect(description).toContain('最长盯着命令结束')
    expect(description).toContain('命令继续执行')
    expect(description).not.toContain('中断')
  })

  it('requires terminalId for terminal_read and accepts optional readEndPosition', () => {
    expect(TERMINAL_READ_SCHEMA.safeParse({ terminalId: 'term-1' }).success).toBe(true)
    expect(
      TERMINAL_READ_SCHEMA.safeParse({
        terminalId: 'term-1',
        readEndPosition: 0
      }).success
    ).toBe(true)
    expect(TERMINAL_READ_SCHEMA.safeParse({ readEndPosition: 0 }).success).toBe(false)
    expect(
      TERMINAL_READ_SCHEMA.safeParse({
        terminalId: 'term-1',
        readEndPosition: -1
      }).success
    ).toBe(false)
  })

  it('requires terminalId for terminal_stop', () => {
    expect(TERMINAL_STOP_SCHEMA.safeParse({ terminalId: 'term-1' }).success).toBe(true)
    expect(TERMINAL_STOP_SCHEMA.safeParse({}).success).toBe(false)
    expect(TERMINAL_STOP_SCHEMA.safeParse({ terminalId: '   ' }).success).toBe(false)
  })

  it('maps terminal run and read statuses to four-state contract', () => {
    expect(mapTerminalRunStatus('command_still_running', null)).toBe('running')
    expect(mapTerminalRunStatus('command_stopped', 130)).toBe('cancelled')
    expect(mapTerminalRunStatus('command_completed', 0)).toBe('succeeded')
    expect(mapTerminalRunStatus('command_completed', 1)).toBe('failed')

    expect(mapTerminalReadStatus('running', null)).toBe('running')
    expect(mapTerminalReadStatus('idle', 130)).toBe('cancelled')
    expect(mapTerminalReadStatus('idle', 0)).toBe('succeeded')
    expect(mapTerminalReadStatus('idle', 2)).toBe('failed')
  })
})

describe('tool result data fidelity', () => {
  it('preserves terminal_run data', () => {
    const rendered = renderTerminalRunModelResult({
      toolName: 'terminal_run',
      args: {},
      data: {
        terminalId: 'term-001',
        exitCode: 0,
        internalTrace: 'private-terminal-trace',
        status: 'succeeded',
        output: 'done\n',
        readEndPosition: 5,
        hasMoreOutput: false
      }
    })

    expect(rendered).toContain('done')
    expect(rendered).toContain('succeeded')
    expect(rendered).not.toContain('term-001')
    expect(rendered).toContain('[exitCode: 0]')
    expect(rendered).not.toContain('readEndPosition')
    expect(rendered).not.toContain('hasMoreOutput')
    expect(rendered).not.toContain('skippedChars')
    expect(rendered).not.toContain('private-terminal-trace')
  })

  it('keeps pagination usable after the process exits', () => {
    const rendered = renderTerminalRunModelResult({
      toolName: 'terminal_run',
      args: {},
      data: {
        status: 'failed',
        exitCode: 127,
        terminalId: 'term',
        readEndPosition: 42,
        hasMoreOutput: true
      }
    })
    expect(rendered).toContain('[exitCode: 127]')
    expect(rendered).toContain('[terminalId: term]')
    expect(rendered).toContain('[readEndPosition: 42]')
    expect(rendered).toContain('[hasMoreOutput: true]')
  })

  it('preserves terminal_read data', () => {
    const rendered = renderTerminalReadModelResult({
      toolName: 'terminal_read',
      args: { terminalId: 'term-001' },
      data: {
        status: 'running',
        output: 'more\n',
        readEndPosition: 12,
        hasMoreOutput: true
      }
    })

    expect(rendered).toContain('running')
    expect(rendered).not.toContain('term-001')
  })

  it('renders history loss even on the final page', () => {
    for (const toolName of ['terminal_run', 'terminal_read']) {
      const rendered = renderTerminalRunModelResult({
        toolName,
        args: {},
        data: { status: 'succeeded', exitCode: 0, output: 'tail', skippedChars: 300 }
      })
      expect(rendered).toContain('[skippedChars: 300]')
      expect(rendered).not.toContain('readEndPosition')
    }
  })

  it('renders terminal_stop confirmation', () => {
    const rendered = renderTerminalStopModelResult({
      toolName: 'terminal_stop',
      args: { terminalId: 'term-001' },
      data: { terminalId: 'term-001', status: 'stopped' }
    })

    expect(rendered).toContain('term-001')
    expect(rendered).toContain('stopped')
  })

  it('renders session limit errors with actionable terminal ids', () => {
    const rendered = renderTerminalRunModelError({
      toolName: 'terminal_run',
      args: {},
      data: {
        error: 'terminal_session_limit_reached',
        sessions: [
          {
            terminalId: 'term-001',
            status: 'running',
            command: 'git log',
            runningSeconds: 12
          },
          { terminalId: 'term-002', status: 'idle', command: '', runningSeconds: 0 }
        ]
      }
    })

    expect(rendered).toContain('terminal_session_limit_reached')
    expect(rendered).toContain('terminalId=term-001')
    expect(rendered).toContain('git log')
    expect(rendered).toContain('terminalId=term-002')
    expect(rendered).toContain('terminal_stop')
  })

  it('renders a retry hint when the limit error has no session ids yet', () => {
    const rendered = renderTerminalRunModelError({
      toolName: 'terminal_run',
      args: {},
      data: { error: 'terminal_session_limit_reached', sessions: [] }
    })

    expect(rendered).toContain('terminal_session_limit_reached')
    expect(rendered).toContain('retry')
  })

  it('falls back to generic rendering for other terminal_run errors', () => {
    const rendered = renderTerminalRunModelError({
      toolName: 'terminal_run',
      args: {},
      data: { error: 'empty command' }
    })

    expect(rendered).toBe('Error: empty command')
  })
})
