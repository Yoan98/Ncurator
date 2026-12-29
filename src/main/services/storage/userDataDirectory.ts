import { lstatSync, mkdirSync, readdirSync, readlinkSync, renameSync, rmdirSync } from 'node:fs'
import { hostname } from 'node:os'
import { join } from 'node:path'

type Profile = 'production' | 'dev' | 'local'

const stat = (file: string) => lstatSync(file, { throwIfNoEntry: false })

// A running Chromium profile cannot safely be renamed on macOS even though the OS allows it.
function assertClosed(directory: string): void {
  const lock = join(directory, 'SingletonLock')
  if (!stat(lock)) return
  const owner = /^(.*)-(\d+)$/.exec(readlinkSync(lock))
  if (owner?.[1] === hostname() && Number(owner[2]) > 0) {
    try {
      process.kill(Number(owner[2]), 0)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ESRCH') return
      throw error
    }
  }
  throw new Error('Previous application is still running: ' + directory)
}

// Run before Electron opens logs, sessions or SQLite. Both paths share a parent, so the
// directory (including WAL files) moves in one operation and never needs a copy fallback.
function moveProfile(appData: string, profile: Profile): string {
  const suffix = profile === 'production' ? '' : '-' + profile
  const destination = join(appData, 'cubebun' + suffix)
  const source = join(appData, 'ncurator' + suffix)
  const existing = stat(destination)
  if (existing && !existing.isDirectory())
    throw new Error('Unexpected profile path: ' + destination)

  const previous = stat(source)
  if (!previous) {
    if (!existing) mkdirSync(destination, { recursive: true })
    return destination
  }

  if (!previous.isDirectory()) throw new Error('Unexpected profile path: ' + source)
  if (existing && readdirSync(destination).length) {
    // Electron can recreate caches at its default path under the old package name.
    if (!stat(join(source, 'app.sqlite')) && stat(join(destination, 'app.sqlite')))
      return destination
    throw new Error('Conflicting data directories: ' + source + ' / ' + destination)
  }
  assertClosed(source)
  // Windows cannot rename over an existing directory. rmdir fails if it became nonempty.
  if (existing) rmdirSync(destination)
  renameSync(source, destination)
  return destination
}

export function prepareUserDataDirectory(appData: string, profile: Profile): string {
  const directory = moveProfile(appData, profile)
  const previous = join(directory, 'domestic-account')
  const legacy = stat(previous)
  if (legacy) {
    const account = join(directory, 'account')
    if (!legacy.isDirectory() || stat(account))
      throw new Error('Conflicting account directories: ' + previous + ' / ' + account)
    assertClosed(directory)
    renameSync(previous, account)
  }
  return directory
}
