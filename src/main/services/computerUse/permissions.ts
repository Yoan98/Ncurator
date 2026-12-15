import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod/v4'
import { askConsent, type ComputerUseCall } from './consent'

const exec = promisify(execFile)
const permissionStatus = z.object({
  id: z.literal('status'),
  result: z.object({
    accessibility: z.boolean(),
    screenRecording: z.boolean(),
    helper: z.object({ path: z.string() })
  })
})

// The helper can run from a signed copy outside the enclosing app. Ask that process,
// since Electron's own systemPreferences reports the permissions of the wrong bundle.
export async function readMacPermissions(helper: string, signal: AbortSignal) {
  const { stdout } = await new Promise<{ stdout: string }>((resolve, reject) => {
    const proxy = execFile(
      helper,
      [],
      { signal, timeout: 15000, encoding: 'utf8' },
      (error, out) => {
        if (error) reject(error)
        else resolve({ stdout: out })
      }
    )
    proxy.stdin?.on('error', reject)
    proxy.stdin?.end(
      JSON.stringify({ id: 'status', method: 'permissionStatus', params: {} }) + '\n'
    )
  })
  const { result } = permissionStatus.parse(JSON.parse(stdout))
  const executable = await realpath(result.helper.path)
  const application = path.resolve(executable, '../../..')
  const original = await realpath(helper)
  if (
    path.basename(application) !== path.basename(path.resolve(original, '../../..')) ||
    executable !== path.join(application, 'Contents/MacOS/NCuratorComputerUse')
  )
    throw new Error('Invalid permission target')
  if (executable !== original) {
    const digest = async (file: string) =>
      createHash('sha256')
        .update(await readFile(file, { signal }))
        .digest('hex')
    const [expected, actual] = await Promise.all([digest(original), digest(executable)])
    if (expected !== actual) throw new Error('Unexpected permission helper')
  }
  await exec('/usr/bin/codesign', ['--verify', '--deep', '--strict', application], {
    signal,
    timeout: 10000
  })
  return {
    application,
    accessibility: result.accessibility,
    screenRecording: result.screenRecording
  }
}

export async function ensurePermissions(
  helper: string,
  call: ComputerUseCall,
  signal: AbortSignal,
  onTarget: (app?: string) => void
): Promise<boolean> {
  if (process.platform !== 'darwin') return true
  const current = await readMacPermissions(helper, signal)
  if (current.accessibility && current.screenRecording) return true
  onTarget(current.application)
  try {
    const answer = await askConsent(
      call,
      {
        kind: 'permissions',
        accessibility: !current.accessibility,
        screenRecording: !current.screenRecording
      },
      signal
    )
    if (answer === 'Deny') return false
    const checked = await readMacPermissions(helper, signal)
    return checked.accessibility && checked.screenRecording
  } finally {
    onTarget()
  }
}
