import os from 'node:os'
import { windowsTtyInput } from '../../../../src/main/services/ai/human/tools/terminal/platform/WindowsTerminalAdapter'
import { setTimeout as delay } from 'node:timers/promises'
import { it, expect, afterEach, describe } from 'vitest'
import { TerminalSessionManager } from '../../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import { TERMINAL_WRITE_STDIN_SCHEMA } from '../../../../src/main/services/ai/human/tools/terminal/toolSchemas'
import { appendTerminalSessions } from '../../../../src/main/services/ai/human/memory/terminalSessions'
import { messagesFromLogEntries } from '../../../../src/main/services/ai/human/memory/conversationLogMessages'
import type { HumanRuntimeCache } from '../../../../src/main/services/ai/human/types'
import { buildReviewHistory } from '../../../../src/main/services/ai/human/node/handNode/reviewHistory'
import type { ChatMessageLogEntry } from '../../../../src/shared/types'

const win = process.platform === 'win32'
const scope = { chatSessionId: 'partner', workspaceId: '' }
const start = {
  ...scope,
  runId: 'first',
  workspaceRootPath: os.tmpdir(),
  platform: win ? ('windows' as const) : ('macos' as const),
  command: win ? 'powershell -NoProfile' : 'zsh -i',
  tty: true,
  maxWaitSeconds: 1
}
const sleep = win ? 'Start-Sleep 60' : 'sleep 60'
const managers: TerminalSessionManager[] = []
function create(options: ConstructorParameters<typeof TerminalSessionManager>[0] = {}) {
  const manager = new TerminalSessionManager(options)
  managers.push(manager)
  return manager
}
afterEach(async () => {
  await Promise.all(managers.splice(0).map((m) => m.dispose()))
})

it('converts only real Windows Enter and Backspace keys, including a split CRLF', () => {
  expect(windowsTtyInput(' A\n中\r\nB\rC\n\n\b\x03 ', false)).toBe(' A\r中\rB\rC\r\r\x7f\x03 ')
  expect(windowsTtyInput('\nnext\n', true)).toBe('next\r')
  expect(windowsTtyInput('\n', true)).toBe('')
  expect(windowsTtyInput('test\\n', false)).toBe('test\\n')
})

it('preserves raw input and rejects ambiguous actions', () => {
  const args = { terminalId: 'id', chars: ' \r\n\t ' }
  expect(TERMINAL_WRITE_STDIN_SCHEMA.parse(args)).toEqual(args)
  expect(TERMINAL_WRITE_STDIN_SCHEMA.safeParse({ ...args, action: 'close' }).success).toBe(false)
  expect(
    TERMINAL_WRITE_STDIN_SCHEMA.safeParse({ ...args, chars: '', action: 'interrupt' }).success
  ).toBe(true)
})

it('persists only changed snapshots after complete tool batches and replays the same prefix', async () => {
  const manager = create()
  const log: ChatMessageLogEntry[] = []
  const ctx = {
    partnerId: scope.chatSessionId,
    runId: 'r',
    isSubagent: false,
    appendMessageLog: async (entries: ChatMessageLogEntry[]) => {
      log.push(...entries)
    }
  }
  const cache: HumanRuntimeCache = { familyToolsets: {}, toolsetTools: {}, toolCallCount: 0 }
  await appendTerminalSessions(ctx, cache, manager)
  expect(log).toHaveLength(0)
  const { terminalId } = await manager.run({
    ...start,
    command: sleep,
    tty: false,
    maxWaitSeconds: 0
  })
  const pendingToolCallIds = new Set(['outstanding'])
  cache.conversationProjection = { pendingImages: [], pendingToolCallIds }
  await appendTerminalSessions(ctx, cache, manager)
  expect(log).toHaveLength(0)
  pendingToolCallIds.clear()
  await appendTerminalSessions(ctx, cache, manager)
  await appendTerminalSessions({ ...ctx, runId: 'next' }, cache, manager)
  expect(log).toEqual([
    {
      kind: 'terminal_sessions',
      content: '<terminal_sessions>running: ' + terminalId + '</terminal_sessions>'
    }
  ])
  const prefix = messagesFromLogEntries(log)
  const restored = { ...cache, messages: prefix.slice() }
  await appendTerminalSessions(ctx, restored, manager)
  await appendTerminalSessions(ctx, restored, create())
  await appendTerminalSessions(ctx, restored, create())
  expect(log).toHaveLength(2)
  expect(log[1]).toEqual({
    kind: 'terminal_sessions',
    content: '<terminal_sessions>none</terminal_sessions>'
  })
  expect(restored.messages.slice(0, 1)).toEqual(prefix)
  expect(messagesFromLogEntries(log)).toEqual(restored.messages)
})

describe.runIf(win || process.platform === 'darwin')('real terminal interactions', () => {
  it('rejects out-of-range reads before waiting, writing, interrupting or closing a live PTY', async () => {
    const manager = create()
    const { terminalId } = await manager.run(start)
    const key = { ...scope, terminalId }
    const invalid = { ...key, readEndPosition: Number.MAX_SAFE_INTEGER }
    await expect(manager.read({ ...invalid, maxWaitSeconds: 60 })).rejects.toThrow(
      'readEndPosition'
    )
    await expect(manager.read({ ...invalid, chars: 'exit 9\r' })).rejects.toThrow('readEndPosition')
    await expect(manager.read({ ...invalid, action: 'interrupt' })).rejects.toThrow(
      'readEndPosition'
    )
    await expect(manager.read({ ...invalid, action: 'close' })).rejects.toThrow('readEndPosition')
    expect(manager.list(scope)).toMatchObject([{ terminalId, status: 'running' }])
    const result = await manager.read({ ...key, chars: 'exit 0\r', maxWaitSeconds: 6 })
    expect(result).toMatchObject({ terminalStatus: 'exited', exitCode: 0 })
    expect(manager.list(scope)).toHaveLength(0)
  }, 12000)

  it.runIf(win)(
    'keeps long lines on page one after PTY progress redraws',
    async () => {
      const line = '结果-' + 'abc1234567'.repeat(24) + '-完成'
      const result = await create().run({
        ...start,
        command: [
          'foreach ($i in 1..6) {',
          "  Write-Progress -Activity '测试' -PercentComplete ($i * 15)",
          '  Start-Sleep -Milliseconds 120',
          '}',
          "Write-Progress -Activity '测试' -Completed",
          `Write-Output '${line}'`
        ].join('\n'),
        maxWaitSeconds: 10
      })
      expect(result.exitCode).toBe(0)
      expect(result.hasMoreOutput).toBe(false)
      expect(result.output).toContain(line)
    },
    15000
  )

  it('reuses the explicitly started shell across 100 writes, preserves state and exits normally', async () => {
    const manager = create()
    const first = await manager.run(start)
    const key = { ...scope, terminalId: first.terminalId }
    expect(first.terminalStatus).toBe('running')
    let cursor = first.readEndPosition
    async function send(chars: string, marker: string) {
      const deadline = Date.now() + 6000
      let text = ''
      do {
        const page = await manager.read({ ...key, readEndPosition: cursor, chars })
        chars = ''
        cursor = page.readEndPosition
        text += page.output
        if (text.includes(marker)) return
        await delay(15)
      } while (Date.now() < deadline)
      expect(text.slice(-500)).toContain(marker)
    }
    await send(
      win
        ? "$env:NC_SAMPLE='中文'; $n=0; Set-Location ..; $saved=$PWD; 'rea'+'dy'\n"
        : "export NC_SAMPLE='中文'; n=0; cd ..; saved=$PWD; echo rea''dy\r",
      'ready'
    )
    if (win) await send("if (!(Get-Module PSReadLine)){ 'history-'+'off' }\r\n", 'history-off')
    await manager.stopByRun('other')
    for (let n = 1; n <= 100; n++) {
      await send(
        win
          ? "$n++; if($saved.Path -eq $PWD.Path){ $env:NC_SAMPLE+'-'+$n+'!' }\r"
          : '((++n)); [[ $saved == $PWD ]] && printf \'%s-%s!\\n\' "$NC_SAMPLE" "$n"\r',
        '中文-' + n + '!'
      )
    }
    const last = await manager.read({
      ...key,
      chars: 'exit 7\r',
      readEndPosition: cursor,
      maxWaitSeconds: 5
    })
    expect(last.exitCode).toBe(7)
    expect(manager.list(scope)).toEqual([])
  }, 30000)

  it('sends Ctrl+C to an interactive Python program without closing its PTY', async () => {
    const manager = create()
    const first = await manager.run({
      ...start,
      // Make Python the foreground process. A noninteractive wrapper zsh
      // receives the same SIGINT and can otherwise report 130 after Python exits 0.
      command: (win ? 'python' : 'exec python3') + ' -I -i -q',
      maxWaitSeconds: 2
    })
    const key = { ...scope, terminalId: first.terminalId }
    expect(first.terminalStatus).toBe('running')
    let cursor = first.readEndPosition
    let output = ''
    const waitFor = async (marker: string) => {
      const deadline = Date.now() + 5000
      while (!output.includes(marker) && Date.now() < deadline) {
        const page = await manager.read({ ...key, readEndPosition: cursor })
        cursor = page.readEndPosition
        output += page.output
        if (page.exitCode !== null) break
        await delay(30)
      }
      expect(output).toContain(marker)
    }
    await manager.read({
      ...key,
      chars: "import time; n=41; print('live'+str(n),flush=True); time.sleep(30)\r"
    })
    await waitFor('live41')
    await manager.read({ ...key, action: 'interrupt' })
    await waitFor('KeyboardInterrupt')
    const last = await manager.read({
      ...key,
      readEndPosition: cursor,
      chars: "print('resumed'+str(n+1)); exit(0)\r",
      maxWaitSeconds: 6
    })
    expect(last.output).toContain('resumed42')
    // Ctrl+C also interrupts the enclosing Windows PowerShell -Command pipeline.
    // Even after Python resumes and exits successfully, that shell itself exits 1.
    expect(last.exitCode).toBe(win ? 1 : 0)
  }, 20000)

  it('allows close to preempt a pending read without touching other sessions or admitting a pipe write', async () => {
    const manager = create({ maxSessionsPerChat: 1 })
    const first = await manager.run({ ...start, command: sleep, tty: false, maxWaitSeconds: 0 })
    const key = { ...scope, terminalId: first.terminalId }
    await expect(manager.run({ ...start, runId: 'another' })).rejects.toThrow(
      'terminal_session_limit_reached'
    )
    await expect(manager.read({ ...key, chars: ' ' })).rejects.toThrow('普通管道')
    await expect(
      manager.read({ ...key, chatSessionId: 'subagent', action: 'close' })
    ).rejects.toThrow('terminal_not_found')
    const pending = manager.read({ ...key, maxWaitSeconds: 60 })
    await delay(200)
    const result = await manager.read({ ...key, action: 'close' })
    expect(result.returnReason).toBe('command_stopped')
    expect((await pending).returnReason).toBe('command_stopped')
    expect(manager.list(scope)).toEqual([])
  }, 8000)

  it('expires retained results but never expires a running process', async () => {
    const manager = create({ readMaxTokens: 1, resultTtlMs: 100 })
    const first = await manager.run({
      ...start,
      command: win ? "'abcdef'" : 'echo abcdef',
      tty: false,
      maxWaitSeconds: 6
    })
    expect(first.hasMoreOutput).toBe(true)
    expect(manager.list(scope)[0]?.status).toBe('exited')
    await delay(180)
    expect(manager.list(scope)).toEqual([])
  }, 8000)
})

it('keeps human instructions across dozens of calls without treating receipts or terminal state as authorization', () => {
  const context = { attachments: [], selectedReferences: [] }
  const entries: ChatMessageLogEntry[] = [
    { kind: 'user', messageId: 'u1', input: 'only blue', content: 'only blue', context },
    {
      kind: 'assistant',
      content: 'private-plan',
      toolCalls: [{ id: 'first', name: 'file_read', args: {} }]
    },
    ...Array.from({ length: 60 }, (_, i) => ({
      kind: 'tool' as const,
      toolCallId: 't' + i,
      toolName: 'file_read',
      ok: true,
      content: 'result-' + i + ' ' + '.'.repeat(500)
    })),
    {
      kind: 'task_receipt',
      input: 'receipt',
      content: 'receipt',
      context: { ...context, source: 'termination', sourceTaskId: 'stopped' }
    },
    {
      kind: 'user',
      input: 'yes blue',
      content: 'yes blue',
      context: { ...context, source: 'question_reply' }
    },
    { kind: 'terminal_sessions', content: 'private-state' },
    { kind: 'user', messageId: 'u2', input: 'latest', content: 'latest', context }
  ]
  const { history, stats } = buildReviewHistory(
    entries
      .map((entry, seq) => ({
        id: String(seq),
        createdAt: seq,
        seq,
        entry,
        partnerId: 'p',
        runId: 'r'
      }))
      .reverse(),
    new Set(),
    'u2'
  )
  expect(history).toMatch(/only blue.*result-59.*yes blue/s)
  expect(history).not.toMatch(/private-plan|receipt|private-state|latest|result-0 /)
  expect(stats.omitted).toBeGreaterThan(0)
  expect(stats.toolCount).toBeLessThanOrEqual(40)
  expect(stats.historyTokens).toBeLessThanOrEqual(10000)
})

it('identifies a pending review as a task receipt even after compaction covers it', () => {
  const entries: ChatMessageLogEntry[] = [
    {
      kind: 'task_receipt',
      messageId: 'receipt',
      input: 'background output',
      content: 'background output',
      context: {
        attachments: [],
        selectedReferences: [],
        source: 'subagent',
        sourceTaskId: 'child'
      }
    },
    { kind: 'assistant', content: '', toolCalls: [] },
    {
      kind: 'annotation',
      eventType: 'compaction_checkpoint',
      payload: {
        compactBlockId: 'cut',
        throughSeq: 2,
        sourceMessageCount: 2,
        retainedUserMessages: [],
        summary: 'unfinished work'
      }
    }
  ]
  const { currentSource, history } = buildReviewHistory(
    entries.map((entry, i) => ({
      id: String(i),
      createdAt: i,
      seq: i + 1,
      entry,
      partnerId: 'p',
      runId: 'r'
    })),
    new Set(),
    'receipt'
  )
  expect(currentSource).toBe('subagent')
  expect(history).not.toContain('background output')
  expect(history).toContain('unfinished work')
})
