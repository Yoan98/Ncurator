import os from 'node:os'
import path from 'node:path'

export const getTerminalStartDirectory = (): string => os.homedir()

export const resolveTerminalWorkdir = (
  workdir?: string,
  defaultDirectory = getTerminalStartDirectory()
): string => (workdir ? path.normalize(workdir.trim()) : defaultDirectory)
