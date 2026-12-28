import fs from 'node:fs/promises'
import path from 'node:path'
import type { DocumentEngine } from '../../../../documentEngines/commands'

// Each command has its own endpoint. Only an explicit invocation of a bundled launcher
// passes the corresponding request variable to the CLI, never to arbitrary child programs.
export const writeLauncher = async (
  bin: string,
  kind: 'browser' | 'drawing' | 'video' | DocumentEngine,
  cli: string,
  url: string
) => {
  const key = 'NCURATOR_' + kind.toUpperCase() + '_REQUEST'
  const windows = process.platform === 'win32'
  const file = path.join(bin, 'ncurator-' + kind + (windows ? '.cmd' : ''))
  const quote = (value: string) =>
    windows ? '"' + value.replaceAll('%', '%%') + '"' : "'" + value.replaceAll("'", "'\\''") + "'"
  const command = quote(process.execPath) + ' ' + quote(cli)
  const script = windows
    ? [
        '@echo off',
        'setlocal DisableDelayedExpansion',
        'set "ELECTRON_RUN_AS_NODE=1"',
        'set "' + key + '=' + url + '"',
        command + ' %*',
        ''
      ].join('\r\n')
    : [
        '#!/bin/sh',
        'export ELECTRON_RUN_AS_NODE=1',
        'export ' + key + '=' + quote(url),
        'exec ' + command + ' "$@"',
        ''
      ].join('\n')
  await fs.writeFile(file, script, { mode: 0o700 })
}
