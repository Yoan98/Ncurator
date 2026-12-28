import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { runHandBatches } from '../../../../src/main/services/ai/human/node/handNode/schedule'
import { TerminalResourceLog } from '../../../../src/main/services/logging/TerminalResourceLog'
import {
  TerminalSessionManager,
  type TerminalCommandResult
} from '../../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'

const managers: TerminalSessionManager[] = []
const tempRoots: string[] = []

const createManager = (
  environment?: Record<string, string>,
  yieldMs = 120,
  readMaxTokens?: number
) => {
  const manager = new TerminalSessionManager({
    yieldMs,
    stopGraceMs: 1000,
    environment,
    readMaxTokens
  })
  managers.push(manager)
  return manager
}

const createRoot = async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-terminal-'))
  tempRoots.push(root)
  return root
}

const writeCommandStub = async (
  directoryPath: string,
  commandName: string,
  output: string,
  exitCode = 0
) => {
  const commandPath = path.join(directoryPath, commandName)
  await fs.writeFile(
    commandPath,
    `#!/bin/sh\nprintf '%s\\n' '${output}'\nexit ${String(exitCode)}\n`
  )
  await fs.chmod(commandPath, 0o755)
}

const finishCommand = async (
  manager: TerminalSessionManager,
  result: TerminalCommandResult,
  chatSessionId: string,
  workspaceId: string
) => {
  let current = result
  let output = current.output
  while (current.exitCode === null || current.hasMoreOutput) {
    current = await manager.read({
      terminalId: result.terminalId,
      chatSessionId,
      workspaceId,
      readEndPosition: current.readEndPosition,
      maxWaitSeconds: 10
    })
    output += current.output
  }
  return { exitCode: current.exitCode, output }
}

afterEach(async () => {
  await Promise.all(managers.splice(0).map((manager) => manager.dispose()))
  await Promise.all(
    tempRoots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true }))
  )
})

describe('terminal transports', () => {
  const platform = process.platform === 'win32' ? 'windows' : 'macos'
  const scope = {
    chatSessionId: 'transport',
    workspaceId: 'workspace',
    runId: 'run',
    platform
  } as const

  it('commits successive implicit pages only with their tool receipts, including the last page', async () => {
    const manager = createManager(undefined, 10000, 1)
    const workspaceRootPath = await createRoot()
    const command =
      platform === 'windows'
        ? "[Console]::Write('abcdefghijklmnop'); exit 3"
        : 'printf abcdefghijklmnop; exit 3'
    const deferred = { deferDelivery: true }
    const first = await manager.withInteractions(
      [],
      async () => {
        const page = await manager.run({
          ...scope,
          toolCallId: 'start',
          workspaceRootPath,
          command
        })
        expect(page).toMatchObject({ output: 'abcd', exitCode: 3, hasMoreOutput: true })
        manager.confirmDelivery(new Set(['start']))
        return page
      },
      deferred
    )
    const key = { ...scope, terminalId: first.terminalId }
    const read = (toolCallId: string, readEndPosition?: number) =>
      manager.read({ ...key, toolCallId, readEndPosition })
    const batch = (work: () => Promise<void>) =>
      manager.withInteractions([key.terminalId], work, deferred)
    await batch(async () => {
      expect((await read('a')).output).toBe('efgh')
      await expect(read('beyond-end', 17)).rejects.toThrow(
        'readEndPosition 超出当前输出范围，当前末尾位置为 16。\n省略 readEndPosition 可从上次交付位置 8 继续读取。'
      )
      expect((await read('b')).output).toBe('ijkl')
      // The second result failed to reach the transcript.
      manager.confirmDelivery(new Set(['a']))
    })
    await expect(
      batch(async () => {
        expect((await read('c')).output).toBe('ijkl')
        expect((await read('d')).output).toBe('mnop')
        throw Error('log write failed')
      })
    ).rejects.toThrow('log write failed')
    await batch(async () => {
      expect((await read('back', 0)).output).toBe('abcd')
      expect((await read('e')).output).toBe('ijkl')
      expect(await read('f')).toMatchObject({ output: 'mnop', exitCode: 3, hasMoreOutput: false })
      expect(manager.list(scope)).toHaveLength(1)
      manager.confirmDelivery(new Set(['back', 'e', 'f']))
    })
    expect(manager.list(scope)).toHaveLength(0)
    await expect(read('g')).rejects.toThrow('terminal_not_found')
  })

  it('keeps unread output after an invalid cursor and accepts the exact end', async () => {
    const manager = createManager(undefined, 10000, 2)
    const first = await manager.run({
      ...scope,
      workspaceRootPath: await createRoot(),
      command:
        platform === 'windows'
          ? "[Console]::Write('ABCDEFGHIJ'); exit 3"
          : 'printf ABCDEFGHIJ; exit 3'
    })
    expect(first).toMatchObject({ output: 'ABCDEFGH', hasMoreOutput: true, exitCode: 3 })
    const key = { ...scope, terminalId: first.terminalId }
    await expect(
      manager.read({ ...key, chatSessionId: 'other', readEndPosition: 11 })
    ).rejects.toThrow('terminal_not_found')
    await expect(manager.read({ ...key, readEndPosition: 9_007_199_254_740 })).rejects.toThrow(
      'readEndPosition 超出当前输出范围，当前末尾位置为 10。\n省略 readEndPosition 可从上次交付位置 8 继续读取。'
    )
    expect((await manager.read({ ...key, readEndPosition: 0 })).output).toBe('ABCDEFGH')
    await manager.withInteractions(
      [first.terminalId],
      async () => {
        expect(await manager.read({ ...key, toolCallId: 'tail' })).toMatchObject({
          output: 'IJ',
          readEndPosition: 10,
          hasMoreOutput: false,
          exitCode: 3
        })
        expect(
          await manager.read({ ...key, toolCallId: 'end', readEndPosition: 10 })
        ).toMatchObject({
          output: '',
          readEndPosition: 10,
          hasMoreOutput: false
        })
        manager.confirmDelivery(new Set(['tail', 'end']))
      },
      { deferDelivery: true }
    )
    expect(manager.list(scope)).toHaveLength(0)
  })

  it('executes six short launches before committing their joint receipt without exhausting capacity', async () => {
    const root = await createRoot()
    const manager = new TerminalSessionManager({ maxSessionsPerChat: 5, yieldMs: 5000 })
    managers.push(manager)
    const calls = Array.from({ length: 6 }, (_, index) => ({
      toolName: 'terminal_run',
      toolCallId: String(index),
      args: {}
    }))
    const results = await manager.withInteractions(
      [],
      async () => {
        const pages = await runHandBatches(
          calls,
          async (call) => {
            const result = await manager.run({
              ...scope,
              toolCallId: call.toolCallId,
              workspaceRootPath: root,
              tty: false,
              command: platform === 'windows' ? 'Write-Output ok' : 'printf ok'
            })
            return { id: call.toolCallId, result }
          },
          () => {}
        )
        manager.confirmDelivery(new Set(calls.map((c) => c.toolCallId)))
        return pages
      },
      { deferDelivery: true }
    )
    expect(manager.list(scope)).toHaveLength(0)
    expect(results.map(({ id }) => id)).toEqual(calls.map(({ toolCallId }) => toolCallId))
    for (const { result } of results) {
      expect(result.exitCode).toBe(0)
      expect(result.output).toContain('ok')
    }
  }, 30000)

  it.each([false, true])(
    'reads multiline output and executes a failing command only once (tty=%s)',
    async (tty) => {
      const manager = createManager(undefined, 50, 12)
      const root = await createRoot()
      const command =
        platform === 'windows'
          ? [
              'Add-Content -LiteralPath count.txt -Value x -Encoding Ascii',
              'Write-Output \'中文😀 "quoted"\'',
              "[Console]::Error.WriteLine('stderr-tail')",
              'cmd /d /c exit 7'
            ].join('\n')
          : "echo x >> count.txt\nprintf '%s\\n' '中文😀 \"quoted\"'\necho stderr-tail >&2\n(exit 7)"
      const statuses: string[] = []
      const result = await manager.run({
        ...scope,
        workspaceRootPath: root,
        tty,
        command,
        observe: () => ({ append: () => {}, finish: (status) => statuses.push(status) })
      })
      const done = await finishCommand(manager, result, scope.chatSessionId, scope.workspaceId)
      expect(done.exitCode).toBe(7)
      expect(done.output).toContain('中文😀 "quoted"')
      expect(done.output).toContain('stderr-tail')
      expect(statuses).toEqual(['failed'])
      expect((await fs.readFile(path.join(root, 'count.txt'), 'utf8')).trim()).toBe('x')
      expect(manager.list(scope)).toHaveLength(0)
    },
    20000
  )

  it.each(['user stop', 'run cancellation', 'partner removal', 'shutdown'])(
    'terminates a running pipe and its child on %s',
    async (reason) => {
      const manager = createManager(undefined, 50)
      const root = await createRoot()
      const command =
        platform === 'windows'
          ? "$child = Start-Process -FilePath powershell.exe -ArgumentList '-NoProfile -NonInteractive -Command Start-Sleep -Seconds 30' -PassThru -NoNewWindow; [IO.File]::WriteAllText((Join-Path $pwd 'pid'), [string]$child.Id); $child.WaitForExit()"
          : 'sleep 30 & echo $! > pid; wait'
      const statuses: string[] = []
      const result = await manager.run({
        ...scope,
        ownerPartnerId: 'parent',
        workspaceRootPath: root,
        command,
        observe: () => ({ append: () => {}, finish: (status) => statuses.push(status) })
      })
      expect(result.returnReason).toBe('command_still_running')
      const pid = await vi.waitFor(
        async () => {
          const value = Number(await fs.readFile(path.join(root, 'pid'), 'utf8'))
          expect(value).toBeGreaterThan(0)
          process.kill(value, 0)
          return value
        },
        { timeout: 8000 }
      )
      if (reason === 'run cancellation') await manager.stopByRun(scope.runId)
      else if (reason === 'partner removal') await manager.closeByChatSession('parent')
      else if (reason === 'shutdown') await manager.dispose()
      else {
        const stopped = await manager.read({
          ...scope,
          terminalId: result.terminalId,
          action: 'close'
        })
        expect(stopped).toMatchObject({
          returnReason: 'command_stopped',
          terminalStatus: 'exited',
          exitCode: 130
        })
      }
      expect(manager.list(scope)).toHaveLength(0)
      expect(statuses).toEqual(['cancelled'])
      await vi.waitFor(
        () =>
          expect(() => process.kill(pid, 0)).toThrow(expect.objectContaining({ code: 'ESRCH' })),
        { timeout: 4000 }
      )
    },
    20000
  )
})

describe.skipIf(process.platform === 'win32')('terminal session manager', () => {
  it('interrupts read waits for new input and resumes the same process until exit', async () => {
    const manager = createManager(undefined, 50)
    const scope = { chatSessionId: 'chat-wait', workspaceId: 'workspace-wait' }
    const root = await createRoot()
    const running = await manager.run({
      ...scope,
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-wait',
      command: 'while [ ! -f ready ]; do sleep 0.05; done; echo finished; false'
    })
    const read = {
      ...scope,
      terminalId: running.terminalId,
      readEndPosition: running.readEndPosition
    }
    const timed = await manager.read({ ...read, maxWaitSeconds: 1 })
    expect(timed.terminalStatus).toBe('running')
    let pending = false
    const interrupted = manager.read({
      ...read,
      maxWaitSeconds: 600,
      hasPendingUserMessages: () => pending
    })
    pending = true
    expect((await interrupted).terminalStatus).toBe('running')
    const finished = manager.read({ ...read, maxWaitSeconds: 600 })
    await fs.writeFile(path.join(root, 'ready'), '')
    expect(await finished).toMatchObject({
      terminalStatus: 'exited',
      exitCode: 1,
      output: expect.stringContaining('finished')
    })
  }, 10_000)

  it('reports a direct shell exit and releases the session once the last page is read', async () => {
    const manager = createManager(undefined, 50)
    const scope = { chatSessionId: 'chat-exit', workspaceId: 'workspace-exit' }
    const root = await createRoot()
    const statuses: string[] = []
    const running = await manager.run({
      ...scope,
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-exit',
      tty: true,
      command: 'while [ ! -f ready ]; do sleep 0.05; done; exit 0',
      observe: () => ({ append: () => undefined, finish: (status) => statuses.push(status) })
    })
    const read = { ...scope, terminalId: running.terminalId, maxWaitSeconds: 5 }
    await fs.writeFile(path.join(root, 'ready'), '')
    expect(await manager.read(read)).toMatchObject({ terminalStatus: 'exited', exitCode: 0 })
    expect(statuses).toEqual(['completed'])
    await expect(manager.read(read)).rejects.toThrow('terminal_not_found')
  })

  it('updates cwd from a leading cd before yielding a long-running command', async () => {
    const manager = createManager(undefined, 250)
    const root = await createRoot()
    const nested = path.join(root, 'nested')
    await fs.mkdir(nested)

    const running = await manager.run({
      chatSessionId: 'chat-cwd-mac',
      workspaceId: 'workspace-cwd-mac',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-cwd-mac',
      command: `cd "${nested}"; while true; do sleep 0.05; done`
    })

    expect(running.returnReason).toBe('command_still_running')
    expect(running.currentTerminalPath).toBe(nested)

    const stopped = await manager.read({
      terminalId: running.terminalId,
      chatSessionId: 'chat-cwd-mac',
      workspaceId: 'workspace-cwd-mac',
      action: 'close'
    })
    expect(stopped.returnReason).toBe('command_stopped')
  })

  it('watches a command for maxWaitSeconds then yields without stopping it', async () => {
    const manager = createManager(undefined, 2_000)
    const root = await createRoot()
    const startedAt = Date.now()
    const running = await manager.run({
      chatSessionId: 'chat-max-wait',
      workspaceId: 'workspace-max-wait',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-max-wait',
      command: 'sleep 10; printf WAIT_FINISHED\\n',
      maxWaitSeconds: 1
    })
    const elapsedMs = Date.now() - startedAt

    expect(running.returnReason).toBe('command_still_running')
    expect(elapsedMs).toBeGreaterThanOrEqual(900)
    expect(elapsedMs).toBeLessThan(1_800)

    const stillRunning = await manager.read({
      terminalId: running.terminalId,
      chatSessionId: 'chat-max-wait',
      workspaceId: 'workspace-max-wait'
    })
    expect(stillRunning.terminalStatus).toBe('running')
    expect(stillRunning.output).not.toContain('WAIT_FINISHED')

    const stopped = await manager.read({
      terminalId: running.terminalId,
      chatSessionId: 'chat-max-wait',
      workspaceId: 'workspace-max-wait',
      action: 'close'
    })
    expect(stopped.returnReason).toBe('command_stopped')
  })

  it('can watch longer than the session default until the command finishes', async () => {
    const manager = createManager(undefined, 80)
    const root = await createRoot()
    const completed = await manager.run({
      chatSessionId: 'chat-max-wait-finish',
      workspaceId: 'workspace-max-wait-finish',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-max-wait-finish',
      command: 'sleep 0.2; printf done\\n',
      maxWaitSeconds: 2
    })

    expect(completed.returnReason).toBe('command_completed')
    expect(completed.exitCode).toBe(0)
    expect(completed.output).toContain('done')
  })

  it('uses deterministic UTF-8 for Chinese files even when the parent locale is invalid', async () => {
    const manager = createManager({ LANG: 'C', LC_ALL: 'C', LC_CTYPE: 'C' }, 1000)
    const root = await createRoot()
    const chineseDirectory = path.join(root, '中文目录')
    await fs.mkdir(chineseDirectory)
    await fs.writeFile(path.join(root, 'sample-edit_中文.docx'), 'fixture', 'utf8')

    const scope = {
      chatSessionId: 'chat-unicode',
      workspaceId: 'workspace-unicode',
      workspaceRootPath: root,
      platform: 'macos' as const,
      runId: 'run-unicode'
    }
    const run = async (command: string) =>
      finishCommand(
        manager,
        await manager.run({ ...scope, command }),
        scope.chatSessionId,
        scope.workspaceId
      )
    const listed = await run('ls -1')

    expect(listed.exitCode).toBe(0)
    expect(listed.output).toContain('中文目录')
    expect(listed.output).toContain('sample-edit_中文.docx')
    expect(listed.output).not.toContain('????')

    const changed = await run(`cd "中文目录"; printf '中文输出😀\\n'; pwd`)
    expect(changed.exitCode).toBe(0)
    expect(changed.output).toContain('中文输出😀')
    expect(changed.output).toContain(chineseDirectory)
  })

  it('runs commands larger than the PTY input line limit', async () => {
    const manager = createManager(undefined, 1000)
    const root = await createRoot()
    let observed = ''
    const longComment = `# ${'long-command-payload-'.repeat(1500)}`
    const result = await manager.run({
      chatSessionId: 'chat-long-command',
      workspaceId: 'workspace-long-command',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-long-command',
      observe: () => ({
        append: (text) => {
          observed += text
        },
        finish: () => {}
      }),
      command: `${longComment}\nprintf '超长命令正常\\n'`
    })

    expect(result.exitCode).toBe(0)
    expect(result.output).toContain('超长命令正常')
    expect(observed.trim()).toBe('超长命令正常')
  })

  it('reports only the gap before the requested cursor after scrollback eviction', async () => {
    const manager = new TerminalSessionManager({ retainedScrollbackChars: 1024, readMaxTokens: 64 })
    managers.push(manager)
    const scope = { chatSessionId: 'trim', workspaceId: 'tmp' }
    const first = await manager.run({
      ...scope,
      workspaceRootPath: await createRoot(),
      platform: 'macos',
      runId: 'trim',
      command: "printf '%02048d' 1"
    })
    const lost = first.readEndPosition - first.output.length
    expect(lost).toBeGreaterThanOrEqual(1024)
    expect(first.skippedChars).toBe(lost)
    const read = (readEndPosition?: number) =>
      manager.read({ ...scope, terminalId: first.terminalId, readEndPosition })
    expect((await read()).skippedChars).toBeUndefined()
    expect((await read(0)).skippedChars).toBe(lost)
    expect((await read(12)).skippedChars).toBe(lost - 12)
    const second = await read(first.readEndPosition)
    expect(second.skippedChars).toBeUndefined()
    expect(second.readEndPosition).toBe(first.readEndPosition + second.output.length)
  })

  it('keeps completed output readable until every chunk has been consumed', async () => {
    const manager = createManager(undefined, 2_000, 1_000)
    const root = await createRoot()
    const expected = Array.from({ length: 4_000 }, (_, index) => `output-${index + 1}`).join('\n')
    const sourcePath = path.join(root, 'expected.txt')
    await fs.writeFile(sourcePath, expected, 'utf8')

    const result = await manager.run({
      chatSessionId: 'chat-output',
      workspaceId: 'workspace-output',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-output',
      command: `sed -n '1,4000p' "${sourcePath}"`
    })
    let combined = result.output
    let cursor = result.readEndPosition
    let hasMore = result.hasMoreOutput || result.exitCode === null
    while (hasMore) {
      const next = await manager.read({
        terminalId: result.terminalId,
        chatSessionId: 'chat-output',
        workspaceId: 'workspace-output',
        readEndPosition: cursor,
        maxWaitSeconds: 10
      })
      combined += next.output
      cursor = next.readEndPosition
      hasMore = next.hasMoreOutput || next.exitCode === null
    }

    expect(combined.replace(/^\n/u, '').trimEnd()).toBe(expected)
    await expect(
      manager.read({
        terminalId: result.terminalId,
        chatSessionId: 'chat-output',
        workspaceId: 'workspace-output',
        readEndPosition: cursor
      })
    ).rejects.toThrow()
  })

  it('can isolate Node and Python availability without changing the app process', async () => {
    const root = await createRoot()
    const binRoot = await createRoot()
    await writeCommandStub(binRoot, 'node', 'v22.0.0')
    await writeCommandStub(binRoot, 'python3', 'python unavailable', 127)
    const manager = createManager({ PATH: `${binRoot}:/usr/bin:/bin` }, 1000)

    const nodeResult = await manager.run({
      chatSessionId: 'chat-env',
      workspaceId: 'workspace-env',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-env',
      command: 'node --version'
    })
    const nodeCompleted = await finishCommand(manager, nodeResult, 'chat-env', 'workspace-env')
    const pythonResult = await manager.run({
      chatSessionId: 'chat-env',
      workspaceId: 'workspace-env',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-env',
      command: 'python3 --version'
    })
    const pythonCompleted = await finishCommand(manager, pythonResult, 'chat-env', 'workspace-env')

    expect(nodeCompleted.exitCode).toBe(0)
    expect(nodeCompleted.output).toContain('v22.0.0')
    expect(pythonCompleted.exitCode).toBe(127)
    expect(pythonCompleted.output).toContain('python unavailable')
    expect(process.execPath).not.toBe(path.join(binRoot, 'node'))
  })

  it('can expose a Python-only terminal profile', async () => {
    const root = await createRoot()
    const binRoot = await createRoot()
    await writeCommandStub(binRoot, 'node', 'node unavailable', 127)
    await writeCommandStub(binRoot, 'python3', 'Python 3.12.0')
    const manager = createManager({ PATH: `${binRoot}:/usr/bin:/bin` }, 1000)

    const nodeResult = await manager.run({
      chatSessionId: 'chat-python',
      workspaceId: 'workspace-python',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-python',
      command: 'node --version'
    })
    const nodeCompleted = await finishCommand(
      manager,
      nodeResult,
      'chat-python',
      'workspace-python'
    )
    const pythonResult = await manager.run({
      chatSessionId: 'chat-python',
      workspaceId: 'workspace-python',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-python',
      command: 'python3 --version'
    })
    const pythonCompleted = await finishCommand(
      manager,
      pythonResult,
      'chat-python',
      'workspace-python'
    )

    expect(nodeCompleted.exitCode).toBe(127)
    expect(pythonCompleted.exitCode).toBe(0)
    expect(pythonCompleted.output).toContain('Python 3.12.0')
  })

  it('can expose a terminal profile without Node or Python', async () => {
    const root = await createRoot()
    const binRoot = await createRoot()
    await writeCommandStub(binRoot, 'node', 'node unavailable', 127)
    await writeCommandStub(binRoot, 'python3', 'python unavailable', 127)
    const manager = createManager({ PATH: `${binRoot}:/usr/bin:/bin` }, 1000)

    const nodeResult = await manager.run({
      chatSessionId: 'chat-empty',
      workspaceId: 'workspace-empty',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-empty',
      command: 'node --version'
    })
    const nodeCompleted = await finishCommand(manager, nodeResult, 'chat-empty', 'workspace-empty')
    const pythonResult = await manager.run({
      chatSessionId: 'chat-empty',
      workspaceId: 'workspace-empty',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-empty',
      command: 'python3 --version'
    })
    const pythonCompleted = await finishCommand(
      manager,
      pythonResult,
      'chat-empty',
      'workspace-empty'
    )

    expect(nodeCompleted.exitCode).toBe(127)
    expect(pythonCompleted.exitCode).toBe(127)
  })

  it('rejects a new session beyond the per-run concurrent limit but allows closing an existing session', async () => {
    const manager = new TerminalSessionManager({
      yieldMs: 100,
      stopGraceMs: 1000,
      maxConcurrentSessions: 2
    })
    managers.push(manager)
    const root = await createRoot()
    const longCommand = 'sleep 30'
    const first = await manager.run({
      chatSessionId: 'chat-limit',
      workspaceId: 'workspace-limit',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-limit',
      command: longCommand
    })
    const second = await manager.run({
      chatSessionId: 'chat-limit',
      workspaceId: 'workspace-limit',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-limit',
      command: longCommand
    })
    expect(first.returnReason).toBe('command_still_running')
    expect(second.returnReason).toBe('command_still_running')

    await expect(
      manager.run({
        chatSessionId: 'chat-limit',
        workspaceId: 'workspace-limit',
        workspaceRootPath: root,
        platform: 'macos',
        runId: 'run-limit',
        command: 'echo blocked'
      })
    ).rejects.toThrow('terminal_session_limit_reached')

    await manager.read({
      chatSessionId: 'chat-limit',
      workspaceId: 'workspace-limit',
      terminalId: first.terminalId,
      action: 'close'
    })
    expect(manager.list({ chatSessionId: 'chat-limit' })).toHaveLength(1)
  })

  it('allows a new run while a previous run still holds running sessions', async () => {
    const manager = new TerminalSessionManager({
      yieldMs: 100,
      stopGraceMs: 500,
      maxConcurrentSessions: 1
    })
    managers.push(manager)
    const root = await createRoot()
    const previous = await manager.run({
      chatSessionId: 'chat-run-scope',
      workspaceId: 'workspace-run-scope',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-previous',
      command: 'sleep 30'
    })
    expect(previous.returnReason).toBe('command_still_running')

    const next = await manager.run({
      chatSessionId: 'chat-run-scope',
      workspaceId: 'workspace-run-scope',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-next',
      command: 'sleep 30'
    })
    expect(next.returnReason).toBe('command_still_running')

    for (const terminalId of [previous.terminalId, next.terminalId]) {
      await manager.read({
        terminalId,
        chatSessionId: 'chat-run-scope',
        workspaceId: 'workspace-run-scope',
        action: 'close'
      })
    }
  })

  it('keeps live sessions when the per-chat total cap is reached', async () => {
    const manager = new TerminalSessionManager({
      yieldMs: 100,
      stopGraceMs: 500,
      maxConcurrentSessions: 5,
      maxSessionsPerChat: 2
    })
    managers.push(manager)
    const root = await createRoot()
    const oldest = await manager.run({
      chatSessionId: 'chat-reclaim',
      ownerPartnerId: 'chat-reclaim',
      workspaceId: 'workspace-reclaim',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-oldest',
      command: 'sleep 30'
    })
    const newer = await manager.run({
      chatSessionId: 'child-chat-reclaim',
      ownerPartnerId: 'chat-reclaim',
      workspaceId: 'workspace-reclaim',
      workspaceRootPath: root,
      platform: 'macos',
      runId: 'run-newer',
      command: 'sleep 30'
    })

    const newCommand = {
      chatSessionId: 'chat-reclaim',
      ownerPartnerId: 'chat-reclaim',
      workspaceId: 'workspace-reclaim',
      workspaceRootPath: root,
      platform: 'macos' as const,
      runId: 'run-fresh',
      command: 'echo reclaimed'
    }
    await expect(manager.run(newCommand)).rejects.toThrow('terminal_session_limit_reached')
    expect(
      manager.list({ chatSessionId: 'chat-reclaim' }).map((session) => session.terminalId)
    ).toEqual([oldest.terminalId])
    expect(
      (
        await manager.read({
          terminalId: oldest.terminalId,
          chatSessionId: 'chat-reclaim',
          workspaceId: 'workspace-reclaim'
        })
      ).terminalStatus
    ).toBe('running')

    const surviving = await manager.read({
      terminalId: newer.terminalId,
      chatSessionId: 'child-chat-reclaim',
      workspaceId: 'workspace-reclaim'
    })
    expect(surviving.terminalStatus).toBe('running')

    await manager.read({
      terminalId: oldest.terminalId,
      chatSessionId: 'chat-reclaim',
      workspaceId: 'workspace-reclaim',
      action: 'close'
    })
    const fresh = await manager.run(newCommand)
    const finishedFresh = await finishCommand(manager, fresh, 'chat-reclaim', 'workspace-reclaim')
    expect(finishedFresh.exitCode).toBe(0)
    await manager.read({
      terminalId: newer.terminalId,
      chatSessionId: 'child-chat-reclaim',
      workspaceId: 'workspace-reclaim',
      action: 'close'
    })
  })
})

describe.skipIf(process.platform !== 'win32')('terminal session manager on Windows', () => {
  it('reserves partner capacity while shells bootstrap across runs', async () => {
    const root = await createRoot()
    const manager = new TerminalSessionManager({ maxSessionsPerChat: 2, yieldMs: 50 })
    managers.push(manager)
    const jobs = [1, 2, 3].map((id) =>
      manager.run({
        chatSessionId: 'child-' + id,
        ownerPartnerId: 'owner',
        runId: 'run-' + id,
        workspaceId: 'scope',
        platform: 'windows',
        workspaceRootPath: root,
        command: 'Start-Sleep -Seconds 10'
      })
    )
    const results = await Promise.allSettled(jobs)
    expect(results.filter((x) => x.status === 'fulfilled')).toHaveLength(2)
    expect(results.find((x) => x.status === 'rejected')).toMatchObject({
      reason: { message: 'terminal_session_limit_reached', scope: 'partner', limit: 2 }
    })
  }, 30000)

  it('keeps successful early pipeline exits distinct from real PowerShell errors', async () => {
    const root = await createRoot()
    await fs.writeFile(path.join(root, 'input.txt'), 'one\ntwo\nthree\n')
    const manager = createManager(undefined, 5000)
    const run = (command: string) =>
      manager.run({
        chatSessionId: 'pipeline',
        workspaceId: 'pipeline',
        workspaceRootPath: root,
        runId: 'pipeline',
        platform: 'windows',
        command
      })
    const pipeline = 'Get-Content input.txt | Select-Object -Skip 1 -First 1'
    const [ok, mixed, missing, native] = await Promise.all([
      run(pipeline),
      run('Write-Error bad -ErrorAction SilentlyContinue; ' + pipeline),
      run('Get-Content missing.txt -ErrorAction SilentlyContinue'),
      run('cmd.exe /d /c exit 7')
    ])
    const error = await run("Write-Error '错误示例'")
    expect(error.exitCode).toBe(1)
    expect(error.output).toContain('错误示例')
    expect(error.output).not.toMatch(/__ncurator_|FromBase64String|ReadAllText|Invoke-Expression/)
    expect(ok.output).toContain('two')
    expect([ok.exitCode, mixed.exitCode, missing.exitCode, native.exitCode]).toEqual([0, 1, 1, 7])
  }, 30000)

  it('releases the host before reading remaining pages and preserves the command exit code', async () => {
    const root = await createRoot()
    const manager = new TerminalSessionManager({ yieldMs: 50, readMaxTokens: 8 })
    managers.push(manager)
    const log = new TerminalResourceLog(root, '1.2.3')
    manager.resourceLog = log
    const closed = vi.spyOn(log, 'closed')
    const result = await manager.run({
      chatSessionId: 'chat-pages',
      workspaceId: 'workspace-pages',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-pages',
      command:
        "Start-Sleep -Milliseconds 250; Write-Output ('private-text' * 20); cmd.exe /d /c exit 7"
    })
    expect(result.returnReason).toBe('command_still_running')
    await vi.waitFor(() => expect(closed).toHaveBeenCalledOnce(), { timeout: 15000 })
    const finished = await finishCommand(manager, result, 'chat-pages', 'workspace-pages')
    expect(finished.exitCode).toBe(7)
    expect(finished.output).toContain('private-text'.repeat(20))
    await manager.dispose()
    expect(closed).toHaveBeenCalledOnce()
    const content = await fs.readFile(path.join(root, 'logs', 'terminal.log'), 'utf8')
    expect(content).toContain('created=1 exited=1 active=0')
    expect(content).not.toMatch(/private-text|chat-pages|run-pages|cmd\.exe|Start-Sleep/)
    expect(content).not.toContain(root)
  })

  it('handles direct shell exit and concurrent shutdown exactly once', async () => {
    const root = await createRoot()
    const manager = createManager()
    const log = new TerminalResourceLog(root, '1.2.3')
    manager.resourceLog = log
    const closed = vi.spyOn(log, 'closed')
    const scope = {
      chatSessionId: 'chat-shutdown',
      workspaceId: 'workspace-shutdown',
      workspaceRootPath: root,
      platform: 'windows' as const,
      runId: 'run-shutdown'
    }
    const exited = await manager.run({ ...scope, command: 'exit 23' })
    expect(
      (await finishCommand(manager, exited, scope.chatSessionId, scope.workspaceId)).exitCode
    ).toBe(23)
    const running = await manager.run({ ...scope, command: 'Start-Sleep -Seconds 60' })
    expect(running.returnReason).toBe('command_still_running')
    await Promise.all([manager.closeByChatSession(scope.chatSessionId), manager.dispose()])
    expect(closed).toHaveBeenCalledTimes(2)
    expect(manager.list(scope)).toHaveLength(0)
  })

  it('keeps PowerShell and native command output in UTF-8', async () => {
    const manager = createManager({ PYTHONIOENCODING: 'cp1252', PYTHONUTF8: '0' }, 2000)
    const root = await createRoot()
    const chineseDirectory = path.join(root, '中文目录')
    await fs.mkdir(chineseDirectory)
    await fs.writeFile(path.join(root, 'sample-edit_中文.txt'), 'fixture', 'utf8')

    const powershell = await manager.run({
      chatSessionId: 'chat-windows-unicode',
      workspaceId: 'workspace-windows-unicode',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-windows-unicode',
      command:
        `Write-Output '中文输出😀'; Get-ChildItem -Name; ` +
        `Write-Output ([Console]::InputEncoding.WebName); ` +
        `Write-Output ([Console]::OutputEncoding.WebName); ` +
        `Write-Output ($OutputEncoding.WebName)`
    })

    expect(powershell.exitCode).toBe(0)
    expect(powershell.output).toContain('中文输出😀')
    expect(powershell.output).toContain('中文目录')
    expect(powershell.output).toContain('sample-edit_中文.txt')
    expect(powershell.output.match(/utf-8/giu)?.length).toBeGreaterThanOrEqual(3)

    const native = await manager.run({
      chatSessionId: 'chat-windows-unicode',
      workspaceId: 'workspace-windows-unicode',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-windows-unicode',
      command: 'cmd.exe /d /c dir /b'
    })
    expect(native.output).toContain('中文目录')
    expect(native.output).toContain('sample-edit_中文.txt')

    const changed = await manager.run({
      chatSessionId: 'chat-windows-unicode',
      workspaceId: 'workspace-windows-unicode',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-windows-unicode',
      command: `Set-Location "${chineseDirectory}"; Write-Output '持续中文'`
    })
    expect(changed.output).toContain('持续中文')
  })

  it('accepts Set-Location -LiteralPath and tracks the resolved cwd', async () => {
    const manager = createManager(undefined, 2000)
    const root = await createRoot()
    const nested = path.join(root, 'nested-literal')
    await fs.mkdir(nested)

    const relocated = await manager.run({
      chatSessionId: 'chat-windows-literal-path',
      workspaceId: 'workspace-windows-literal-path',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-windows-literal-path',
      command: `Set-Location -LiteralPath '${nested}'; Write-Output ((Get-Location).Path)`
    })

    expect(relocated.exitCode).toBe(0)
    expect(relocated.output).not.toContain('LiteralPath')
    expect(relocated.output).toContain('nested-literal')
    expect(relocated.currentTerminalPath.toLowerCase()).toBe(nested.toLowerCase())
  })

  it('updates cwd before yielding a long-running command', async () => {
    const manager = createManager(undefined, 250)
    const root = await createRoot()
    const nested = path.join(root, 'nested')
    await fs.mkdir(nested)

    const running = await manager.run({
      chatSessionId: 'chat-cwd',
      workspaceId: 'workspace-cwd',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-cwd',
      command: `cd "${nested}"; while ($true) { Start-Sleep -Milliseconds 50 }`
    })

    expect(running.returnReason).toBe('command_still_running')
    expect(running.currentTerminalPath).toBe(nested)
    expect(
      (
        await manager.read({
          terminalId: running.terminalId,
          chatSessionId: 'chat-cwd',
          workspaceId: 'workspace-cwd'
        })
      ).currentTerminalPath
    ).toBe(nested)

    const stopped = await manager.read({
      terminalId: running.terminalId,
      chatSessionId: 'chat-cwd',
      workspaceId: 'workspace-cwd',
      action: 'close'
    })
    expect(stopped.returnReason).toBe('command_stopped')
  })

  it('repeatedly force closes long-running commands without crashing', async () => {
    const manager = createManager(undefined, 100)
    const root = await createRoot()

    for (let index = 0; index < 3; index += 1) {
      const running = await manager.run({
        chatSessionId: `chat-close-${String(index)}`,
        workspaceId: 'workspace-close',
        workspaceRootPath: root,
        platform: 'windows',
        runId: `run-close-${String(index)}`,
        command: 'while ($true) { Start-Sleep -Milliseconds 50 }'
      })
      expect(running.returnReason).toBe('command_still_running')

      const stopped = await manager.read({
        terminalId: running.terminalId,
        chatSessionId: `chat-close-${String(index)}`,
        workspaceId: 'workspace-close',
        action: 'close'
      })
      expect(stopped.returnReason).toBe('command_stopped')
    }
  })

  it('reads output in bounded chunks while advancing the cursor for continuous reading', async () => {
    // Five estimated tokens fit 20 ASCII characters per page.
    const manager = createManager(undefined, 100, 5)
    const root = await createRoot()
    const running = await manager.run({
      chatSessionId: 'chat-chunk',
      workspaceId: 'workspace-chunk',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-chunk',
      command: "Write-Output ('a' * 100); Start-Sleep -Seconds 5"
    })

    expect(running.returnReason).toBe('command_still_running')
    expect(running.output.length).toBeLessThanOrEqual(20)

    await new Promise<void>((resolve) => setTimeout(resolve, 1500))

    const parts = [running.output]
    const hasMoreValues: boolean[] = []
    let cursor = running.readEndPosition
    const readDeadline = Date.now() + 10_000
    while (Date.now() < readDeadline) {
      const read = await manager.read({
        terminalId: running.terminalId,
        chatSessionId: 'chat-chunk',
        workspaceId: 'workspace-chunk',
        readEndPosition: cursor
      })
      expect(read.readEndPosition - cursor).toBe(read.output.length)
      expect(read.output.length).toBeLessThanOrEqual(20)
      hasMoreValues.push(read.hasMoreOutput)
      parts.push(read.output)
      cursor = read.readEndPosition
      if (read.output === '' && !read.hasMoreOutput) break
      if (read.output === '' && read.hasMoreOutput) {
        await new Promise<void>((resolve) => setTimeout(resolve, 50))
      }
    }
    expect(hasMoreValues[0]).toBe(true)
    expect(hasMoreValues.at(-1)).toBe(false)
    expect(parts.join('')).toContain('a'.repeat(100))

    await manager.read({
      terminalId: running.terminalId,
      chatSessionId: 'chat-chunk',
      workspaceId: 'workspace-chunk',
      action: 'close'
    })
  })

  it('rejects a new session beyond the per-run concurrent limit', async () => {
    const manager = new TerminalSessionManager({
      yieldMs: 100,
      stopGraceMs: 1000,
      maxConcurrentSessions: 2
    })
    managers.push(manager)
    const root = await createRoot()
    const longCommand = 'while ($true) { Start-Sleep -Milliseconds 50 }'
    const first = await manager.run({
      chatSessionId: 'chat-limit',
      workspaceId: 'workspace-limit',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-limit',
      command: longCommand
    })
    const second = await manager.run({
      chatSessionId: 'chat-limit',
      workspaceId: 'workspace-limit',
      workspaceRootPath: root,
      platform: 'windows',
      runId: 'run-limit',
      command: longCommand
    })
    expect(first.returnReason).toBe('command_still_running')
    expect(second.returnReason).toBe('command_still_running')

    await expect(
      manager.run({
        chatSessionId: 'chat-limit',
        workspaceId: 'workspace-limit',
        workspaceRootPath: root,
        platform: 'windows',
        runId: 'run-limit',
        command: 'Write-Output blocked'
      })
    ).rejects.toThrow('terminal_session_limit_reached')
  })
})
