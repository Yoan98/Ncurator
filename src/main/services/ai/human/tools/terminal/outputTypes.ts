export type TerminalToolStatus = 'running' | 'succeeded' | 'failed' | 'cancelled'

export type TerminalRunOutput = TerminalReadOutput & { terminalId: string }

export type TerminalReadOutput = {
  status: TerminalToolStatus
  exitCode: number | null
  output: string
  readEndPosition: number
  hasMoreOutput: boolean
  skippedChars?: number
}

export type TerminalStopOutput = {
  terminalId: string
  status: 'stopped'
}

export type TerminalSessionEntry = {
  terminalId: string
  status: 'idle' | 'running' | 'stopping'
  command: string
  runningSeconds: number
}

export type TerminalSessionLimitOutput = {
  error: 'terminal_session_limit_reached'
  sessions: TerminalSessionEntry[]
}
