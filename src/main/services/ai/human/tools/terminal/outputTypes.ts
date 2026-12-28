export type TerminalToolStatus = 'running' | 'succeeded' | 'failed' | 'cancelled'

export type TerminalRunOutput = {
  terminalId: string
  status: TerminalToolStatus
  exitCode: number | null
  output: string
  readEndPosition: number
  hasMoreOutput: boolean
  skippedChars?: number
}
