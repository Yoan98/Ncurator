import { spawn, spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { ensureDevelopmentComputerUse } from '../build/computer-use/prepare.mjs'

const [mode, ...options] = process.argv.slice(2)
if (
  !['production', 'local'].includes(mode) ||
  options.length > 1 ||
  (options.length === 1 && options[0] !== '--no-sidecar')
) {
  throw new Error('Use pnpm run dev or pnpm run dev:test')
}
const root = fileURLToPath(new URL('../../', import.meta.url))
const env = {
  ...process.env,
  NCURATOR_SERVICE_ENV: mode,
  ...(mode === 'local' && { NCURATOR_DISTRIBUTION: 'domestic' })
}
const exec = { cwd: root, env, stdio: 'inherit' }
function prepare(...args) {
  const result = spawnSync(process.execPath, args, exec)
  if (result.error) throw result.error
  if (result.status !== 0) process.exit(result.status ?? 1)
}

const start = performance.now()
await ensureDevelopmentComputerUse()
console.log('[dev] 正在检查 SQLite 和终端组件…')
prepare('scripts/build/native/better-sqlite3.mjs', 'ensure', 'electron')
prepare('scripts/build/native/node-pty.mjs', 'ensure', 'electron')
if (!options.length) {
  console.log('[dev] 正在检查网页抓取组件…')
  prepare('scripts/build/sidecar/ensure.mjs')
}
const require = createRequire(import.meta.url)
const vite = path.join(
  path.dirname(require.resolve('electron-vite/package.json')),
  'bin/electron-vite.js'
)
console.log(
  `[dev] 准备用时 ${((performance.now() - start) / 1000).toFixed(1)} 秒，正在启动 Electron Vite…`
)
const child = spawn(process.execPath, [vite, 'dev'], exec)
child.on('error', (err) => {
  console.error(err.message)
  process.exitCode = 1
})
child.on('exit', (code, signal) => {
  process.exitCode = code ?? (signal ? 1 : 0)
})
