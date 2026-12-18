import { randomUUID } from 'node:crypto'
import { lstat, mkdir, readdir, rmdir, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

/** Live owners never expire; dead owners can be reclaimed. */
export const withDirectoryLock = async (directory, action, options = {}) => {
  const { timeoutMs = 900_000, pollMs = 100, signal } = options
  await mkdir(path.dirname(directory), { recursive: true })
  const owner = `${process.pid}-${randomUUID()}`
  const started = Date.now()
  for (;;) {
    signal?.throwIfAborted()
    try {
      await mkdir(directory)
      try {
        await writeFile(path.join(directory, owner), '', { flag: 'wx' })
      } catch (error) {
        await rmdir(directory).catch(() => {})
        throw error
      }
      break
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
      const lockInfo = await lstat(directory).catch(() => null)
      if (lockInfo && (!lockInfo.isDirectory() || lockInfo.isSymbolicLink()))
        throw new Error(`Unsafe lock directory: ${directory}`)
      const owners = await readdir(directory).catch(() => [])
      for (const old of owners) {
        const pid = Number(old.split('-')[0])
        if (!Number.isSafeInteger(pid) || pid <= 0 || !/^\d+-[a-f0-9-]+$/u.test(old)) continue
        try {
          process.kill(pid, 0)
        } catch (probe) {
          if (probe.code !== 'ESRCH') continue
          try {
            await unlink(path.join(directory, old))
            await rmdir(directory)
          } catch {
            /* another contender won */
          }
        }
      }
      // Recover a creator that died between mkdir and writing its PID token.
      if (!owners.length) {
        const info = await lstat(directory).catch(() => null)
        if (info?.isDirectory() && Date.now() - info.mtimeMs > 5_000)
          await rmdir(directory).catch(() => {})
      }
      if (Date.now() - started >= timeoutMs)
        throw new Error(`Timed out waiting for lock: ${directory}`)
      await delay(pollMs, undefined, { signal })
    }
  }
  try {
    return await action()
  } finally {
    // Remove our token only; never delete a successor's lock recursively.
    await unlink(path.join(directory, owner))
    await rmdir(directory)
  }
}
