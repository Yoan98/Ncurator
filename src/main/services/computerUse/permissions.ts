import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile, realpath } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { z } from 'zod/v4'
import { askConsent, type ComputerUseCall, type ComputerUseGuidance } from './consent'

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

const permissions = ['accessibility', 'screenRecording'] as const
type MacPermission = (typeof permissions)[number]

async function requestMacPermissions(
  application: string,
  missing: MacPermission[],
  signal: AbortSignal
) {
  // LaunchServices must start the *standalone* bundle reported by the validated helper.
  // Don't wait for the user's decision here. The workbench remains available to cancel or recheck.
  await exec(
    '/usr/bin/open',
    ['-n', '-g', application, '--args', '--request-macos-permissions', ...missing],
    {
      signal,
      timeout: 10_000
    }
  )
}

export function createMacPermissionCheck(
  read = readMacPermissions,
  request = requestMacPermissions
) {
  // Calls are serialized by ComputerUseService. Don't repeatedly prompt when the model retries.
  const requested = new Set<MacPermission>()
  return async (
    helper: string,
    call: ComputerUseCall,
    signal: AbortSignal,
    onTarget: (app?: string) => void
  ): Promise<boolean | ComputerUseGuidance> => {
    let current = await read(helper, signal)
    const missing = permissions.filter((key) => !current[key] && !requested.has(key))
    if (missing.length) {
      signal.throwIfAborted()
      try {
        await request(current.application, missing, signal)
        for (const key of missing) requested.add(key)
      } catch {
        // Launch Services can reject a launch. Keep the manual Settings and Finder actions available.
        signal.throwIfAborted()
      }
    }
    if (current.accessibility && current.screenRecording) return true
    try {
      while (!current.accessibility || !current.screenRecording) {
        signal.throwIfAborted()
        onTarget(current.application)
        const answer = await askConsent(
          call,
          {
            kind: 'permissions',
            name: path.basename(current.application, '.app'),
            accessibility: !current.accessibility,
            screenRecording: !current.screenRecording
          },
          signal
        )
        if (typeof answer !== 'string') return answer
        if (answer === 'Deny') return false
        current = await read(helper, signal)
      }
      return true
    } finally {
      onTarget()
    }
  }
}

export const ensurePermissions: ReturnType<typeof createMacPermissionCheck> =
  process.platform === 'darwin' ? createMacPermissionCheck() : async () => true
