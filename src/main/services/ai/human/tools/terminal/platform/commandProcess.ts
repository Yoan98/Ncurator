import type { AiPerformanceLog } from '../../../../../logging/AiPerformanceLog'
import type { TerminalPlatformAdapter } from './TerminalPlatformAdapter'

export type KillableProcess = { readonly pid: number; kill(): void }

export type CommandLaunch = {
  adapter: TerminalPlatformAdapter
  command: string
  commandFile: string
  cwd: string
  env: Record<string, string>
  timing?: ReturnType<AiPerformanceLog['terminal']>
  output: (text: string) => void
  directory: (cwd: string) => void
  exited: (exitCode: number) => void
}

export type CommandProcess = {
  interrupt: () => Promise<void>
  forceTerminate: () => Promise<void>
  write?: (chars: string) => void
}
