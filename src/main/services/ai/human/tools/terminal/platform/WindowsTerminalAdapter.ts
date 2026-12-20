import { execFile } from 'node:child_process'
import type { KillableProcess } from './commandProcess'
import { resolveLeadingCommandCwd } from '../resolveLeadingCommandCwd'
import type { ResolveCommandCwdInput, TerminalPlatformAdapter } from './TerminalPlatformAdapter'

const encodePathLiteral = (value: string): string => Buffer.from(value, 'utf8').toString('base64')

const decodePathLiteral = (value: string): string =>
  `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encodePathLiteral(value)}'))`

const utf8Setup = [
  '$__ncurator_utf8 = [System.Text.UTF8Encoding]::new($false)',
  '[Console]::InputEncoding = $__ncurator_utf8',
  '[Console]::OutputEncoding = $__ncurator_utf8',
  '$OutputEncoding = $__ncurator_utf8'
]

// Both transports evaluate the same UTF-8 source, including quotes and multi-line commands.
const executeCommandFile = (commandFilePath: string) => [
  `$__ncurator_command_file = ${decodePathLiteral(commandFilePath)}`,
  '$__ncurator_command = [IO.File]::ReadAllText($__ncurator_command_file, [Text.Encoding]::UTF8)',
  '$global:LASTEXITCODE = $null',
  '$__ncurator_errors = @()',
  'Invoke-Expression $__ncurator_command -ErrorVariable +__ncurator_errors',
  // Select-Object -First stops the upstream pipeline after collecting enough rows.
  '$__ncurator_succeeded = $?',
  "foreach ($__ncurator_error in $__ncurator_errors) { if ($__ncurator_error.GetType().FullName -ne 'System.Management.Automation.StopUpstreamCommandsException') { $__ncurator_succeeded = $false; break } }",
  '$__ncurator_exit = if ($null -ne $LASTEXITCODE) { $LASTEXITCODE } elseif ($__ncurator_succeeded) { 0 } else { 1 }'
]

// ConPTY expects Enter as CR and Backspace as DEL. A CRLF can span writes.
export function windowsTtyInput(chars: string, previousWasCr: boolean): string {
  const input = previousWasCr && chars.startsWith('\n') ? chars.slice(1) : chars
  return input.replace(/\r?\n/g, '\r').replaceAll('\b', '\x7f')
}

export class WindowsTerminalAdapter implements TerminalPlatformAdapter {
  public readonly platform = 'windows' as const
  public readonly shell = {
    executable: 'powershell.exe',
    args: ['-NoLogo', '-NoProfile']
  }

  public commandArgs(commandFilePath: string, tty: boolean, command: string): string[] {
    // An explicit interactive PowerShell owns the PTY directly. Never pipe a native
    // program through Out-Default in PTY mode: it would see redirected stdout.
    if (tty && /^powershell(?:\.exe)?(?:\s+-(?:NoProfile|NoLogo))*$/i.test(command)) {
      // A model-driven shell must not echo predictions from the user's PSReadLine
      // history or persist its own keystrokes into that history.
      const setup = [...utf8Setup, 'Remove-Module PSReadLine -ErrorAction SilentlyContinue']
      return [
        '-NoLogo',
        ...command
          .split(/\s+/)
          .slice(1)
          .filter((arg) => arg.toLowerCase() !== '-nologo'),
        '-NoExit',
        '-Command',
        setup.join('; ')
      ]
    }
    const script = [
      ...utf8Setup,
      // Drain formatted objects (e.g. Get-Location tables) before the explicit exit.
      // Write-Error echoes its invocation. Keep the loader out of that line.
      ...(tty
        ? executeCommandFile(commandFilePath)
        : [
            'function Invoke-TerminalCommand {',
            ...executeCommandFile(commandFilePath),
            '}',
            '. Invoke-TerminalCommand | Out-Default'
          ]),
      "[IO.File]::WriteAllText(($__ncurator_command_file + '.cwd'), (Get-Location).Path, $__ncurator_utf8)",
      'exit $__ncurator_exit'
    ].join('\n')
    return [...this.shell.args, ...(tty ? [] : ['-NonInteractive']), '-Command', script]
  }

  public async resolveCommandCwd(input: ResolveCommandCwdInput): Promise<string | undefined> {
    return resolveLeadingCommandCwd(input)
  }

  public async forceTerminate(process: KillableProcess): Promise<void> {
    if (process.pid <= 0) return
    await new Promise<void>((resolve) => {
      execFile(
        'taskkill.exe',
        ['/PID', String(process.pid), '/T', '/F'],
        { windowsHide: true, timeout: 3000 },
        (error) => {
          if (error && process.pid > 0) process.kill()
          resolve()
        }
      )
    })
  }
}
