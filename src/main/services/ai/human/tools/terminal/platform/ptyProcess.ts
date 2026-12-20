import { spawn } from 'node:child_process'
import path from 'node:path'
import * as pty from 'node-pty'
import { readFile } from 'node:fs/promises'
import type { CommandLaunch, CommandProcess } from './commandProcess'
import type { TerminalPlatformAdapter } from './TerminalPlatformAdapter'

type TerminalProcess = Pick<pty.IPty, 'pid' | 'kill' | 'write'> & {
  onData(listener: (data: string) => void): void
  onExit(listener: (event: { exitCode: number; signal?: number }) => void): void
}

function spawnTerminal(
  adapter: TerminalPlatformAdapter,
  args: string[],
  cwd: string,
  env: Record<string, string>
): TerminalProcess {
  const { executable: file } = adapter.shell
  const options = { name: 'xterm-256color', cols: 1000, rows: 30, cwd, env }
  if (adapter.platform !== 'windows') return pty.spawn(file, args, options)

  // The build emits a sibling entry. Backend tests run directly from TypeScript.
  const entry = path.join(
    __dirname,
    __filename.endsWith('.ts') ? 'windowsPtyHost.ts' : 'windowsPtyHost.js'
  )
  const child = spawn(process.execPath, [entry], {
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
    stdio: ['ignore', 'pipe', 'ignore', 'ipc'],
    windowsHide: true
  })
  const fail = () => {
    if (child.exitCode === null && !child.killed) child.kill()
  }
  child.on('error', fail)
  const output = child.stdout
  if (!output) {
    fail()
    throw new Error('terminal_output_unavailable')
  }
  output.on('error', fail)
  child.send({ file, args, options })
  return {
    get pid() {
      return child.exitCode === null && child.signalCode === null ? (child.pid ?? 0) : 0
    },
    write(data) {
      if (!child.connected) throw new Error('terminal_closed')
      child.send(data)
    },
    kill: fail,
    onData(listener) {
      output.setEncoding('utf8').on('data', listener)
    },
    onExit(listener) {
      // close follows the final stdout bytes, including on unexpected shell exit.
      child.once('close', (code) => listener({ exitCode: code ?? 1 }))
    }
  }
}

export function spawnPty(input: CommandLaunch): CommandProcess {
  const { adapter, commandFile, command, timing } = input
  const args = adapter.commandArgs(commandFile, true, command)
  const host = spawnTerminal(adapter, args, input.cwd, input.env)
  timing?.spawned()
  let exited = false
  host.onData(input.output)
  host.onExit(async ({ exitCode, signal }) => {
    exited = true
    const cwd = await readFile(commandFile + '.cwd', 'utf8').catch(() => '')
    if (cwd) input.directory(cwd)
    input.exited(signal ? 128 + signal : exitCode)
  })
  const write = (chars: string) => {
    if (exited) throw new Error('terminal_closed')
    host.write(chars)
  }
  return {
    write,
    interrupt: async () => write('\u0003'),
    forceTerminate: async () => {
      if (!exited) await adapter.forceTerminate(host)
    }
  }
}
