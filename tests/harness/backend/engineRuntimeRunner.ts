import JSZip from 'jszip'
import fs from 'node:fs/promises'
import path from 'node:path'
import { createRequire } from 'node:module'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { build } from 'vite'
import { documentApiAssets, documentInputs } from '../../../scripts/build/runtime/document-api.mjs'
import {
  mediaBrowserAssets,
  mediaFontAssets
} from '../../../scripts/build/runtime/media-assets.mjs'
import { obfuscateMainJavaScript } from '../../../scripts/build/package/obfuscation.mjs'
import type { BackendTestRuntime } from './test-types'
import type { AiRunEvent } from '../../../src/shared/types'

const require = createRequire(import.meta.url),
  execute = promisify(execFile)
export type EngineScenarioResult = {
  checks: Record<string, boolean>
  events: AiRunEvent[]
  outputs: string[]
  diagnostics: string[]
}
export const runElectronEngineScenario = async (
  scenario: string,
  runtime: BackendTestRuntime
): Promise<EngineScenarioResult> => {
  const { runId, workspaceRoot, runtimeRoot } = runtime
  const directory = path.join(runtimeRoot, 'electron-host')
  await fs.mkdir(directory, { recursive: true })
  const documents = scenario === 'document-engine-contract'
  if (documents) {
    await execute(process.execPath, ['scripts/build/superdoc-assets.mjs'])
    await fs.mkdir(path.join(directory, 'out/renderer'), { recursive: true })
    await fs.symlink(
      path.resolve('src/renderer/public/superdoc'),
      path.join(directory, 'out/renderer/superdoc'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
  }
  // Standalone contracts use a flat staging directory beside the compiled entry points.
  // Live sessions always bind the case's original disposable workspace.
  const live = scenario.includes('live')
  const workspace = live ? workspaceRoot : directory
  if (!live) {
    for (const { workspacePath } of runtime.fixtureBindings)
      await fs.copyFile(workspacePath, path.join(directory, path.basename(workspacePath)))
  }
  await fs.symlink(
    path.resolve('node_modules'),
    path.join(directory, 'node_modules'),
    process.platform === 'win32' ? 'junction' : 'dir'
  )
  const result = path.join(directory, 'result.json')
  await build({
    configFile: false,
    logLevel: 'error',
    plugins: [mediaFontAssets(), documents ? documentApiAssets() : mediaBrowserAssets()],
    build: {
      ssr: true,
      outDir: path.join(directory, 'out/main'),
      emptyOutDir: false,
      target: 'node22',
      minify: false,
      rollupOptions: {
        input: {
          ...(documents ? documentInputs : {}),
          host: path.resolve('tests/harness/backend/engineRuntimeHost.ts'),
          drawingCli: path.resolve('src/main/services/media/engine/cli.ts'),
          videoCli: path.resolve('src/main/services/media/video/cli.ts')
        },
        external: (id) => !id.startsWith('.') && !path.isAbsolute(id),
        output: {
          format: 'es',
          entryFileNames: '[name].js'
        }
      }
    }
  })
  if (scenario.endsWith('-contract')) {
    const entry = documents
      ? 'out/main/documentCli.js'
      : scenario === 'drawing-engine-contract'
        ? 'out/main/drawingCli.js'
        : 'out/main/videoCli.js'
    const cli = path.join(directory, entry)
    await fs.writeFile(cli, obfuscateMainJavaScript(await fs.readFile(cli, 'utf8'), entry))
  }
  const binding = await execute(process.execPath, [
    'scripts/build/native/better-sqlite3.mjs',
    'path',
    'electron'
  ])
  const environment: NodeJS.ProcessEnv = {
    ...process.env,
    ...(scenario.endsWith('-contract') && process.platform === 'darwin'
      ? { PATH: '/usr/bin:/bin:/usr/sbin:/sbin' }
      : {}),
    NCURATOR_BETTER_SQLITE3_NATIVE_BINDING: binding.stdout.trim().split(/\r?\n/u).at(-1),
    NCURATOR_USER_DATA_PATH: path.join(directory, 'user-data')
  }
  delete environment.ELECTRON_RUN_AS_NODE
  const launcher = path.join(directory, 'launcher.cjs')
  await fs.writeFile(
    path.join(directory, 'package.json'),
    JSON.stringify({ type: 'module', name: 'ncurator-engine-test', version: '2.0.2' })
  )
  await fs.writeFile(
    launcher,
    "import('./out/main/host.js').catch(error=>{console.error(error);require('electron').app.exit(1)})"
  )
  await execute(process.execPath, ['scripts/build/native/node-pty.mjs', 'ensure', 'electron'])
  try {
    const hostStarted = Date.now()
    await execute(
      require('electron') as string,
      [launcher, scenario, directory, workspace, result, runId],
      {
        env: environment,
        timeout:
          scenario === 'human-video-edit-live'
            ? 55 * 60_000
            : scenario.includes('live')
              ? 1200000
              : 240000,
        maxBuffer: 8 * 1024 * 1024
      }
    )
    const elapsed = Date.now() - hostStarted
    const report = await fs.readFile(result, 'utf8').catch((cause: NodeJS.ErrnoException) => {
      if (cause.code !== 'ENOENT') throw cause
      throw new Error(
        `${scenario}: Electron stopped after ${Math.round(elapsed / 1000)}s before writing its report; see evidence.zip for completed rounds`,
        { cause }
      )
    })
    const collected = JSON.parse(report) as EngineScenarioResult
    collected.diagnostics.push(`Electron lifecycle: ${elapsed}ms`)
    if (!scenario.includes('live')) {
      // Measure cleanup after the scenario report, independently of scenario duration.
      const cleanupMs = Date.now() - (await fs.stat(result)).mtimeMs
      collected.diagnostics.push(`Electron cleanup: ${Math.round(cleanupMs)}ms`)
      collected.checks.hostExitedWithoutDeadline = cleanupMs < 90000
    }
    await fs.writeFile(result, JSON.stringify(collected, null, 2))
    return collected
  } finally {
    await execute(process.execPath, ['scripts/build/native/node-pty.mjs', 'ensure', 'node'])
    const zip = new JSZip()
    const collect = async (folder: string, prefix = ''): Promise<void> => {
      for (const entry of await fs.readdir(folder, { withFileTypes: true })) {
        if (
          ['node_modules', 'out', 'user-data', 'runtime'].includes(entry.name) ||
          entry.isSymbolicLink() ||
          entry.name === 'evidence.zip'
        )
          continue
        const file = path.join(folder, entry.name),
          relative = prefix + entry.name
        if (entry.isDirectory()) await collect(file, relative + '/')
        else if (entry.isFile() && !/\.(sqlite(?:-shm|-wal)?|db|env)$/u.test(entry.name))
          zip.file(relative, await fs.readFile(file))
      }
    }
    await collect(directory)
    if (live) {
      const media = scenario === 'human-video-edit-live' ? 'lunar-edit' : 'media'
      await collect(path.join(workspaceRoot, media), media + '/')
    }
    const partners = path.join(directory, 'user-data', 'partners')
    for (const partner of await fs.readdir(partners, { withFileTypes: true }).catch(() => [])) {
      if (!partner.isDirectory()) continue
      const assets = path.join(partners, partner.name, 'runtime', 'assets')
      for (const task of await fs.readdir(assets, { withFileTypes: true }).catch(() => []))
        if (task.isDirectory() && /^video-/u.test(task.name))
          await collect(
            path.join(assets, task.name),
            `runtime-assets/${partner.name}/${task.name}/`
          )
    }
    const reports = path.join(runtime.outputsDir, 'electron-host')
    await fs.mkdir(reports, { recursive: true })
    await fs
      .copyFile(result, path.join(reports, 'result.json'))
      .catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      })
    await fs.writeFile(
      path.join(reports, 'evidence.zip'),
      await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    )
  }
}
