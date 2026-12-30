import { AiPerformanceLog, currentAiLog } from '../../../../src/main/services/logging/AiPerformanceLog'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TerminalResourceLog } from '../../../../src/main/services/logging/TerminalResourceLog'
import { ClientPerformanceLog } from '../../../../src/main/services/logging/ClientPerformanceLog'
import { systemSuspendMonitor } from '../../../../src/main/services/app/systemSuspend'
import { AppStartupLog } from '../../../../src/main/services/logging/AppStartupLog'
import {
  APP_ERROR_LOG_MAX_BYTES,
  AppErrorLogService
} from '../../../../src/main/services/logging/AppErrorLogService'

describe('AppErrorLogService', () => {
  let tempDir = ''

  afterEach(async () => {
    vi.useRealTimers()
    AiPerformanceLog.configure()
    if (tempDir) await fs.rm(tempDir, { recursive: true, force: true })
  })

  it('aggregates slow client samples per minute and flushes on shutdown without raw IPC data', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'client-performance-'))
    const file = path.join(tempDir, 'logs', 'performance.log')
    vi.useFakeTimers()
    const log = new ClientPerformanceLog(tempDir, '1.2.3')
    try {
      log.setVisible(true)
      const start = Date.now()
      vi.advanceTimersByTime(1000)
      log.renderer('frame', start, 99)
      log.renderer('frame', start, 100)
      log.renderer('frame', start + 100, 127)
      log.renderer('click', start, 199)
      log.renderer('keydown', start, Number.NaN)
      log.renderer('input', Infinity, 250)
      Reflect.apply(log.renderer, log, ['private text', start, 300])
      Reflect.apply(log.renderer, log, ['mainLoop', start, 300])
      log.record('partnerOpen', start)
      await expect(fs.access(file)).rejects.toMatchObject({ code: 'ENOENT' })
      vi.advanceTimersByTime(59_000)
      const first = await fs.readFile(file, 'utf8')
      expect(JSON.parse(first).slow).toEqual({
        frame: { count: 2, maxMs: 127, peakAt: new Date(start + 100).toISOString() },
        partnerOpen: { count: 1, maxMs: 1000, peakAt: new Date(start).toISOString() }
      })
      expect(first).not.toContain('private text')
      vi.advanceTimersByTime(60_000)
      expect(await fs.readFile(file, 'utf8')).toBe(first)
      log.record('runSummaries', Date.now() - 201)
    } finally {
      log.dispose()
    }
    const lines = (await fs.readFile(file, 'utf8')).trim().split('\n')
    expect(lines).toHaveLength(2)
    expect(JSON.parse(lines[1]).slow).toEqual({
      runSummaries: { count: 1, maxMs: 201, peakAt: expect.any(String) }
    })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('discards samples from hidden windows and across system sleep', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'client-visibility-'))
    vi.useFakeTimers()
    const log = new ClientPerformanceLog(tempDir, '1.2.3')
    try {
      log.setVisible(true)
      const beforeHide = Date.now()
      log.setVisible(false)
      vi.advanceTimersByTime(1000)
      log.record('partnerOpen', beforeHide)
      log.setVisible(true)
      log.renderer('partnerSwitch', beforeHide, 1000)
      const beforeSuspend = Date.now()
      systemSuspendMonitor.markSuspend()
      vi.advanceTimersByTime(120_000)
      log.record('history', beforeSuspend)
      systemSuspendMonitor.markResume()
      log.renderer('click', beforeSuspend, 120_000)
      vi.advanceTimersByTime(300)
      log.renderer('keydown', Date.now() - 200, 200)
    } finally {
      systemSuspendMonitor.markResume()
      log.dispose()
    }
    const text = await fs.readFile(path.join(tempDir, 'logs', 'performance.log'), 'utf8')
    expect(JSON.parse(text).slow).toEqual({
      keydown: { count: 1, maxMs: 200, peakAt: expect.any(String) }
    })
  })

  it('keeps concurrent AI runs separate, records only metrics and trims whole lines', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ai-log-'))
    AiPerformanceLog.configure(tempDir)
    const file = path.join(tempDir, 'logs', 'ai.log')
    await fs.mkdir(path.dirname(file))
    await fs.writeFile(file, 'old record\n'.repeat(500000))
    const run = (runId: string) =>
      AiPerformanceLog.run(
        {
          runId,
          mainModel: { configId: 'private-config', modelName: 'DeepSeek Flash', effort: 'high' }
        },
        async () => {
          await Promise.resolve()
          const log = currentAiLog()!
          log.llm({
            caller: 'human.brain',
            model: 'sk-private-key',
            durationMs: 321,
            firstDeltaMs: 100,
            retries: 1,
            retryWaitMs: 50,
            ok: true,
            usage: {
              source: 'usage_metadata',
              inputTokens: 80,
              outputTokens: 15,
              cachedInputTokens: 10,
              rawUsage: { output_token_details: { reasoning: 8 }, text: 'private-message' }
            }
          })
          log.compaction(100, 25, 42)
          log.tool('private-tool-name', 'failed', 12, 1, 2)
          log.controlStarted('private-id', 'load_toolset')
          log.controlFinished('private-id', 'load_toolset', true)
          const timer = log.terminal('private-id', 'pipe')
          timer.prepared()
          timer.spawned()
          timer.output(27)
          log.interaction('write', 14, 21, 30)
          log.terminalState(9, 2)
          log.approval('ai', 81, { attempts: 1, historyTokens: 666, omitted: 2 })
          timer.completed()
          log.tool('terminal_run', 'failed', 5, 1, 2, 'private-id')
          timer.released(1)
          return {
            status: 'completed',
            runId,
            partnerId: 'private-partner',
            input: 'private-input',
            finalArtifacts: []
          }
        }
      )
    await Promise.all([
      run('00000000-0000-4000-8000-000000000001'),
      run('00000000-0000-4000-8000-000000000002')
    ])
    const content = await fs.readFile(file, 'utf8')
    expect(content.length).toBeLessThan(3 * 1024 * 1024)
    expect(content.startsWith('old record\n')).toBe(true)
    expect(content).not.toContain('private')
    const rows = content
      .trim()
      .split('\n')
      .filter((x) => x.startsWith('{'))
      .map((x) => JSON.parse(x))
    const summaries = rows.filter((row) => row.event === 'run_end')
    expect(new Set(summaries.map((row) => row.runId)).size).toBe(2)
    for (const summary of summaries)
      expect(summary).toMatchObject({
        round: 1,
        tools: 3,
        failedTools: 2,
        retries: 1,
        retryWaitMs: 50,
        llmMs: 321,
        compactions: 1,
        compactionMs: 42
      })
    expect(rows.find((row) => row.event === 'llm')).toMatchObject({
      cachedInputTokens: 10,
      reasoningTokens: 8,
      firstDeltaMs: 100
    })
    expect(rows.find((row) => row.name === 'terminal_run')).toMatchObject({ terminal: 1 })
    expect(rows.find((row) => row.event === 'terminal_interaction')).toMatchObject({
      operation: 'write',
      durationMs: 14,
      inputChars: 21,
      outputChars: 30
    })
    expect(rows.find((row) => row.event === 'terminal_sessions')).toMatchObject({ seq: 9, count: 2 })
    expect(rows.find((row) => row.event === 'terminal_approval')).toMatchObject({
      stage: 'ai',
      attempts: 1,
      historyTokens: 666,
      omitted: 2
    })
    expect(rows.find((row) => row.event === 'terminal')).toMatchObject({
      outputChars: 27,
      terminal: 1,
      mode: 'pipe',
      durationMs: expect.any(Number),
      firstOutputMs: expect.any(Number),
      exitCode: 1
    })
    expect(currentAiLog()).toBeUndefined()
    AiPerformanceLog.configure(file)
    await expect(run('test')).resolves.toMatchObject({ status: 'completed' })
  })

  it('bounds terminal counters by complete lines and tolerates unwritable logs', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-terminal-log-'))
    const log = new TerminalResourceLog(tempDir, '1.2.3')
    const file = path.join(tempDir, 'logs', 'terminal.log')
    log.opened()
    log.opened()
    log.closed()
    expect(await fs.readFile(file, 'utf8')).toContain('event=active created=1 exited=0 active=1')
    await fs.appendFile(file, 'older sample\n'.repeat(24000))
    log.failure('timeout')
    log.closed()
    log.dispose()
    const content = await fs.readFile(file, 'utf8')
    expect(content.length).toBeLessThan(129 * 1024)
    expect(content.startsWith('older sample\n')).toBe(true)
    expect(content).toContain('event=timeout created=2 exited=1 active=1')
    expect(content).toContain('event=shutdown created=2 exited=2 active=0 rssMiB=')
    expect(content).not.toContain(tempDir)
    expect(() => new TerminalResourceLog(file, '1.2.3').failure('spawn')).not.toThrow()
  })

  it('stops periodic terminal sampling once all hosts have exited', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-terminal-log-'))
    vi.useFakeTimers()
    const log = new TerminalResourceLog(tempDir, '1.2.3')
    log.opened()
    log.closed()
    vi.advanceTimersByTime(30_000)
    vi.useRealTimers()
    const file = path.join(tempDir, 'logs', 'terminal.log')
    await vi.waitFor(
      async () => {
        const content = await fs.readFile(file, 'utf8')
        expect(content).toContain('event=sample created=1 exited=1 active=0')
        if (process.platform === 'win32') expect(content).toMatch(/handles=\d+ threads=\d+/)
      },
      { timeout: 8000 }
    )
    log.opened()
    log.closed()
    log.dispose()
    expect((await fs.readFile(file, 'utf8')).match(/event=active/g)).toHaveLength(2)
  })

  it('keeps the newest complete startup records and tolerates a blocked log directory', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-startup-log-'))
    const log = new AppStartupLog(tempDir, '1.2.3')
    const file = path.join(tempDir, 'logs', 'startup.log')
    expect(await fs.readFile(file, 'utf8')).toContain('start version=1.2.3')
    await fs.appendFile(file, 'old record\n'.repeat(30000))
    log.write('shutdown complete')
    const content = await fs.readFile(file, 'utf8')
    expect(content.length).toBeLessThanOrEqual(128 * 1024)
    expect(content.startsWith('old record\n')).toBe(true)
    expect(content).toContain('shutdown complete')
    expect(() => new AppStartupLog(file, '1.2.3')).not.toThrow()
  })

  it('records the failing stage and error code without paths, credentials, or extra lines', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-startup-log-'))
    const log = new AppStartupLog(tempDir, '1.0')
    const error = Object.assign(
      new Error('open C:\\Users\\Person Name\\secret.db token=abc123\nnext line'),
      { code: 'SQLITE_CANTOPEN' }
    )
    expect(log.failure('database', error)).toContain('SQLITE_CANTOPEN')
    log.failure('services', new Error('Bearer some-key https://example.com/login'))
    const content = await fs.readFile(log.filePath, 'utf8')
    expect(content).toContain('stage=database SQLITE_CANTOPEN')
    expect(content).toContain('stage=services')
    expect(content).not.toMatch(/Person|abc123|next line|some-key|example.com/)
  })

  it('redacts sensitive values and keeps only recent log content when oversized', async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-error-log-'))
    const service = new AppErrorLogService({
      userDataPath: tempDir,
      appVersion: '0.1.58',
      platform: 'win32',
      arch: 'x64'
    })
    const error = new Error(
      'embedding failed at C:\\Users\\Jane\\Documents\\secret.pdf API_KEY=super-secret'
    )
    error.stack = 'Error: C:\\Users\\Jane\\Documents\\secret.pdf'
    service.write({
      module: 'workspace-index',
      error,
      context: { file: 'team/brief.pdf' }
    })

    const firstContent = await fs.readFile(service.getFilePath(), 'utf8')
    expect(firstContent).toContain('module=workspace-index')
    expect(firstContent).toContain('file=team/brief.pdf')
    expect(firstContent).toContain('<redacted>')
    expect(firstContent).toContain('<path>')
    expect(firstContent).not.toContain('super-secret')
    expect(firstContent).not.toContain('Jane')

    for (let index = 0; index < 300; index += 1) {
      service.write({ module: 'workspace-index', error: `failure-${index}-${'x'.repeat(8_000)}` })
    }

    const stats = await fs.stat(service.getFilePath())
    const content = await fs.readFile(service.getFilePath(), 'utf8')
    expect(stats.size).toBeLessThanOrEqual(APP_ERROR_LOG_MAX_BYTES)
    expect(content).toContain('previous log content truncated')
  })
})
