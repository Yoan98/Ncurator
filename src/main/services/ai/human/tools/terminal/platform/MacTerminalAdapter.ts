import { execFile } from 'node:child_process'
import type { KillableProcess } from './commandProcess'
import { resolveLeadingCommandCwd } from '../resolveLeadingCommandCwd'
import type { ResolveCommandCwdInput, TerminalPlatformAdapter } from './TerminalPlatformAdapter'

export class MacTerminalAdapter implements TerminalPlatformAdapter {
  public readonly platform = 'macos' as const
  public readonly shell = {
    executable: '/bin/zsh',
    args: ['-f']
  }
  public commandArgs(commandFilePath: string, tty: boolean, command: string): string[] {
    if (tty && /^(?:\/bin\/)?zsh\s+-i$/.test(command)) return ['-i']
    // Pass the path as an argument so neither the path nor the command needs shell escaping.
    return [
      ...this.shell.args,
      '-c',
      'source "$0"; __ncurator_exit=$?; printf %s "$PWD" > "$0.cwd"; exit $__ncurator_exit',
      commandFilePath
    ]
  }

  public async resolveCommandCwd(input: ResolveCommandCwdInput): Promise<string | undefined> {
    return resolveLeadingCommandCwd(input)
  }

  public async forceTerminate(host: KillableProcess): Promise<void> {
    // Interactive zsh can put foreground jobs into separate process groups.
    const table = await new Promise<string>((resolve) => {
      execFile('/bin/ps', ['-axo', 'pid=,ppid='], { timeout: 1500 }, (error, out) =>
        resolve(error ? '' : out)
      )
    })
    if (host.pid <= 0) return
    const children = new Map<number, number[]>()
    for (const line of table.trim().split('\n')) {
      const [pid, parent] = line.trim().split(/\s+/).map(Number)
      if (pid && parent) children.set(parent, [...(children.get(parent) ?? []), pid])
    }
    const tree = [host.pid]
    for (const pid of tree) tree.push(...(children.get(pid) ?? []))
    for (const pid of tree.reverse()) {
      try {
        process.kill(pid, 'SIGKILL')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
      }
    }
  }
}
