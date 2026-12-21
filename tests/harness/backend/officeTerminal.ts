import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { getTerminalPlatformAdapter } from '../../../src/main/services/ai/human/tools/terminal/platform'

// Only shell children inherit this profile. Electron needs to initialize its own
// sandbox when the host renders a document.
const launcher = `#!/bin/sh
root=\${0%/*}
# zsh creates here-document files using TMPPREFIX rather than TMPDIR.
export TMPPREFIX="$TMPDIR/zsh"
exec /usr/bin/sandbox-exec -D "ROOT=$root" -p '
  (version 1)
  (allow default)
  (deny file-write* (require-not (require-any (subpath (param "ROOT")) (subpath "/dev"))))
  (deny file-read-data (require-all
    (require-any (subpath "/private/tmp") (regex #"/ncurator-ai-[^/]+/"))
    (require-not (subpath (param "ROOT")))))
' /bin/zsh "$@"
`

export async function officeShell(root: string) {
  const executable = path.join(root, 'office-shell')
  await writeFile(executable, launcher, { mode: 0o700, flag: 'wx' })
  return executable
}

// Each backend worker owns one case at a time, including its HOME and TMPDIR.
export async function isolateOfficeTerminal(root: string) {
  if (process.platform !== 'darwin') return
  const shell = getTerminalPlatformAdapter('macos').shell
  const previous = shell.executable
  shell.executable = await officeShell(root)
  return () => {
    shell.executable = previous
  }
}
