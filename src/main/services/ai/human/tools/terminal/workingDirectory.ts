import os from 'node:os'
import path from 'node:path'

export const getTerminalStartDirectory = (): string => os.homedir()

export const resolveTerminalWorkdir = (
  workdir?: string,
  base = getTerminalStartDirectory()
): string => path.resolve(base, workdir?.trim() || '.')
