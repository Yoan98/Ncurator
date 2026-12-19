import { execFile } from 'node:child_process'
import path from 'node:path'
import { appendDiagnosticLine } from './appendDiagnosticLine'

type TerminalIssue = 'spawn' | 'bootstrap' | 'unexpected-exit' | 'force' | 'timeout' | 'cleanup'

export class TerminalResourceLog {
  private readonly filePath: string
  private created = 0
  private exited = 0
  private timer?: NodeJS.Timeout
  private disposed = false

  constructor(
    userData: string,
    private readonly version: string
  ) {
    this.filePath = path.join(userData, 'logs', 'terminal.log')
  }

  opened(): void {
    this.created++
    if (this.timer || this.disposed) return
    this.write('active')
    this.timer = setInterval(() => this.sample(), 30_000)
    this.timer.unref()
  }

  closed(): void {
    this.exited++
  }

  failure(issue: TerminalIssue): void {
    this.write(issue)
  }

  dispose(): void {
    clearInterval(this.timer)
    if (this.created && !this.disposed) this.write('shutdown')
    this.disposed = true
  }

  private sample(): void {
    if (this.created === this.exited) {
      clearInterval(this.timer)
      this.timer = undefined
    }
    const root = process.env.SystemRoot
    if (process.platform !== 'win32' || !root) return this.write('sample')
    // Read only our own OS counters. Never include stderr, command text or paths.
    const shell = path.join(root, 'System32/WindowsPowerShell/v1.0/powershell.exe')
    execFile(
      shell,
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        `$p=Get-Process -Id ${process.pid}; $p.HandleCount; $p.Threads.Count`
      ],
      { windowsHide: true, timeout: 5000, maxBuffer: 1024 },
      (error, stdout) => {
        if (this.disposed) return
        const counts = !error && /^(\d+)\s+(\d+)$/.exec(stdout.trim())
        this.write('sample', counts ? ` handles=${counts[1]} threads=${counts[2]}` : '')
      }
    )
  }

  private write(event: TerminalIssue | 'active' | 'sample' | 'shutdown', counters = ''): void {
    appendDiagnosticLine(
      this.filePath,
      `${new Date().toISOString()} pid=${process.pid} version=${this.version} os=${process.platform}` +
        ` event=${event} created=${this.created} exited=${this.exited} active=${this.created - this.exited}` +
        ` rssMiB=${Math.round(process.memoryUsage.rss() / 1048576)}${counters}\n`
    )
  }
}
