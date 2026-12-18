import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { withDirectoryLock } from '../test/directory-lock.mjs'
import { preserveReleaseTestLogs } from './shared/test-logs.mjs'

const remove = (directory) =>
  rm(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 })
const components = ['resources/web_crawler_sidecar/bin', 'resources/computer-use']

export async function dependencyKey(source, pnpmVersion, env) {
  const manifest = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8'))
  delete manifest.version
  const hash = createHash('sha256').update(
    JSON.stringify([
      manifest,
      process.platform,
      process.arch,
      process.version,
      process.versions.modules,
      pnpmVersion,
      env.NODE_ENV,
      env.NCURATOR_REBUILD_NATIVE,
      env.ELECTRON_MIRROR,
      env.ELECTRON_SKIP_BINARY_DOWNLOAD,
      Object.entries(env)
        .filter(([k]) => /^npm_config_/iu.test(k))
        .sort()
    ])
  )
  for (const file of [
    'pnpm-lock.yaml',
    '.npmrc',
    'pnpm-workspace.yaml',
    '.pnpmfile.cjs',
    'scripts/postinstall.mjs',
    ...Object.values(manifest.pnpm?.patchedDependencies || {}).sort()
  ]) {
    const full = path.join(source, file)
    if (existsSync(full)) hash.update(file).update(await readFile(full))
  }
  return hash.digest('hex')
}

async function clearSource(source) {
  if ((await lstat(source)).isSymbolicLink()) throw new Error('Unexpected release workspace link')
  for (const entry of await readdir(source, { withFileTypes: true })) {
    if (entry.name === 'node_modules' && entry.isDirectory()) continue
    await remove(path.join(source, entry.name))
  }
}

async function moveComponents(from, to) {
  for (const relative of components) {
    const input = path.join(from, relative)
    if (!existsSync(input)) continue
    const target = path.join(to, relative)
    await mkdir(path.dirname(target), { recursive: true })
    await rename(input, target)
  }
}

// Keep pnpm junctions at the same absolute path. Only validated build inputs
// survive a run. Source, staged runtime and dist always start empty.
export async function withReleaseWorkspace(
  { root, commit, pnpm, env, run, testing = false },
  execute
) {
  const base =
    process.env.NCURATOR_RELEASE_WORK_ROOT?.trim() ||
    path.join(os.homedir(), '.ncurator', 'release-work')
  const id = createHash('sha256').update(path.resolve(root)).digest('hex').slice(0, 10)
  const directory = path.resolve(base, `${process.platform}-${process.arch}-${id}`)
  const lock = path.join(directory, '.workspace.lock')
  const source = path.join(directory, 'source')
  const index = path.join(directory, 'export.index')
  const stamp = path.join(directory, 'dependencies.sha256')
  const installed = path.join(source, 'node_modules')
  return withDirectoryLock(
    lock,
    async () => {
      try {
        await mkdir(source, { recursive: true })
        await clearSource(source)
        await rm(index + '.lock', { force: true })
        // A private Git index handles Unicode paths without changing the checkout.
        const git = (...args) =>
          run('git', ['--work-tree=' + source, ...args], {
            cwd: root,
            env: { ...env, GIT_INDEX_FILE: index }
          })
        await git('read-tree', commit)
        await git('checkout-index', '--all')
        const options = { cwd: source, env }
        const version = execFileSync(pnpm, ['--version'], {
          ...options,
          encoding: 'utf8',
          shell: process.platform === 'win32'
        }).trim()
        const key = await dependencyKey(source, version, env)
        const warm =
          existsSync(path.join(installed, '.modules.yaml')) &&
          existsSync(stamp) &&
          (await readFile(stamp, 'utf8')) === key
        await rm(stamp, { force: true })
        if (!warm) await remove(installed)
        const install = () => run(pnpm, ['install', '--frozen-lockfile'], options)
        try {
          await install()
        } catch (error) {
          if (!warm) throw error
          console.warn('[release] cached dependencies failed validation, installing cleanly')
          await remove(installed)
          await install()
        }
        await writeFile(stamp, key)
        if (!testing) await moveComponents(directory, source)
        try {
          await execute(source)
          if (!testing) await moveComponents(source, directory)
        } finally {
          if (testing) await preserveReleaseTestLogs(source, root)
        }
      } finally {
        await clearSource(source)
        await rm(index, { force: true })
      }
    },
    { timeoutMs: 1000 }
  )
}
