import type { KillableProcess } from './commandProcess'
import type { AiRuntimePlatform } from '../../../../types'

export type TerminalShellConfig = {
  executable: string
  args: string[]
}

export type ResolveCommandCwdInput = {
  command: string
  currentPath: string
}

export interface TerminalPlatformAdapter {
  readonly platform: AiRuntimePlatform
  readonly shell: TerminalShellConfig
  commandArgs(commandFilePath: string, tty: boolean, command: string): string[]
  resolveCommandCwd(input: ResolveCommandCwdInput): Promise<string | undefined>
  forceTerminate(process: KillableProcess): Promise<void>
}
