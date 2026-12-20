import { spawn } from 'node:child_process'
import { readFile } from 'node:fs/promises'
import type { CommandLaunch, CommandProcess } from './commandProcess'

export function spawnPipe(input: CommandLaunch): CommandProcess {
  const { adapter, commandFile, cwd, env, timing } = input
  const windows = adapter.platform === 'windows'
  const child = spawn(
    adapter.shell.executable,
    adapter.commandArgs(commandFile, false, input.command),
    {
      cwd,
      env,
      windowsHide: true,
      detached: !windows,
      stdio: ['ignore', 'pipe', 'pipe']
    }
  )
  timing?.spawned()
  let failed = false
  const report = (error: Error) => {
    failed = true
    input.output(error.message + '\n')
  }
  child.on('error', report)
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding('utf8').on('data', input.output).on('error', report)
  }
  // Node emits close after both streams are drained, including data arriving after exit.
  child.once('close', async (code, signal) => {
    const finalPath = await readFile(commandFile + '.cwd', 'utf8').catch(() => '')
    if (finalPath) input.directory(finalPath)
    const exitCode = failed ? 1 : (code ?? (signal === 'SIGINT' ? 130 : 1))
    input.exited(exitCode)
  })

  const forceTerminate = async () => {
    if (!child.pid) return
    if (windows) {
      await adapter.forceTerminate({
        get pid() {
          return child.exitCode === null && child.signalCode === null ? (child.pid ?? 0) : 0
        },
        kill: () => child.kill()
      })
    } else {
      // detached starts a new process group on macOS. Kill the group, including grandchildren.
      try {
        process.kill(-child.pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
  }
  return { interrupt: forceTerminate, forceTerminate }
}
