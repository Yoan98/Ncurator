import { writeFileSync, mkdirSync, rmSync } from 'node:fs'
import path from 'node:path'
import { loadEnv } from 'vite'
import { spawnSync } from 'node:child_process'
import { hashSharedApp } from '../../release/shared/app-hash.mjs'
import { verifySidecarStartup } from '../sidecar/verify.mjs'

const platform = process.argv[2]
if (!['win', 'mac'].includes(platform)) throw new Error('usage: package-app.mjs win|mac [--signed]')
const signed = process.argv.includes('--signed')
const root = process.cwd()
const buildEnvironment = loadEnv('production', root, '')
const sharedAppHash = hashSharedApp(path.join(root, 'release-stage', 'app'))
const run = (command, args) => {
  const result = spawnSync(command, args, {
    cwd: root,
    stdio: 'inherit',
    shell: process.platform === 'win32' && /\.cmd$/u.test(command)
  })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} failed (${result.status})`)
}
const appKey = buildEnvironment.NCURATOR_APP_SECRET_DESKTOP
if (!appKey || appKey.length < 16 || /\s|\$\{/.test(appKey))
  throw new Error('Missing release application key')
const output = path.join(root, 'dist', 'release')
rmSync(output, { recursive: true, force: true })
mkdirSync(output, { recursive: true })
writeFileSync(path.join(root, 'release-stage/app-service.json'), JSON.stringify({ appKey }))
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm'
run(pnpm, [
  'exec',
  'electron-builder',
  '--config',
  'electron-builder.yml',
  `--${platform}`,
  platform === 'win' ? '--x64' : '--arm64',
  '--publish',
  'never',
  ...(signed ? ['--config.forceCodeSigning=true'] : [])
])
writeFileSync(path.join(output, 'shared-app.sha256'), sharedAppHash + '\n')
run(process.execPath, [
  path.join(root, 'scripts/build/package/audit-app.mjs'),
  output,
  path.join(root, 'release-stage/runtime-trace-report.json')
])
const resourcesDirectory =
  platform === 'mac'
    ? path.join(output, 'mac-arm64', 'CubeBun.app', 'Contents', 'Resources')
    : path.join(output, 'win-unpacked', 'resources')
verifySidecarStartup(
  path.join(
    resourcesDirectory,
    'web_crawler_sidecar',
    'bin',
    'web_crawler_sidecar',
    platform === 'win' ? 'web_crawler_sidecar.exe' : 'web_crawler_sidecar'
  )
)
