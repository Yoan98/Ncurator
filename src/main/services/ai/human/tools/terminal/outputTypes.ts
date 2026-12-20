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

export type TerminalSessionEntry = {
  terminalId: string
  status: 'exited' | 'running' | 'stopping'
  command: string
  runningSeconds: number
}

export type TerminalSessionLimitOutput = {
  error: 'terminal_session_limit_reached'
  sessions: TerminalSessionEntry[]
}
