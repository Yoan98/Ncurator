import { createRequire } from 'node:module'
import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { mediaFontAssets } from '../../../scripts/build/runtime/media-assets.mjs'
import { documentApiAssets, documentInputs } from '../../../scripts/build/runtime/document-api.mjs'
import { openDocumentCommands } from '../../../src/main/services/ai/human/tools/terminal/commandRuntime'
import type { AiRunContext } from '../../../src/main/services/ai/types'

// Use production entry points in Node-backed graph tests. Resolve dependencies
// from the launcher directory only, never from a model's working directory.
export function documentRuntime(runtimeRoot: string) {
  let cli: Promise<string> | undefined
  async function bundle() {
    const { build } = await import('vite')
    const outDir = path.join(runtimeRoot, 'document-runtime')
    await build({
      configFile: false,
      logLevel: 'error',
      plugins: [documentApiAssets(), mediaFontAssets()],
      build: {
        ssr: true,
        outDir,
        target: 'node22',
        rollupOptions: {
          input: documentInputs,
          external: (id) => !id.startsWith('.') && !path.isAbsolute(id),
          output: { format: 'es', entryFileNames: '[name].js' }
        }
      }
    })
    await fs.writeFile(path.join(outDir, 'package.json'), JSON.stringify({ type: 'module' }))
    await fs.symlink(
      path.resolve('node_modules'),
      path.join(outDir, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    return path.join(outDir, 'documentCli.js')
  }
  return () => (cli ??= bundle())
}

export const runDocumentScript = async (
  ctx: AiRunContext,
  cwd: string,
  source: string,
  timeout = 60000
) => {
  const cli = await ctx.resolveDocumentCli!()
  const runtime = await openDocumentCommands(ctx, cwd, cli)
  try {
    const file = path.join(path.dirname(cli), 'script.mjs')
    await fs.writeFile(file, source)
    const launcher = path.join(
      runtime.bin,
      process.platform === 'win32' ? 'ncurator-word.cmd' : 'ncurator-word'
    )
    const win = process.platform === 'win32'
    const { stdout } = await promisify(execFile)(
      win ? process.env.ComSpec || 'cmd.exe' : launcher,
      win ? ['/d', '/s', '/c', `""${launcher}" run "${file}""`] : ['run', file],
      { cwd, windowsVerbatimArguments: win, timeout }
    )
    await ctx.backgroundTasks.waitForWriters(ctx.partnerId, ctx.ownerRunId)
    return stdout
  } finally {
    runtime.close()
  }
}

// A Node-backed run launches the real Electron renderer only for paginated previews.
export function wordRenderer(runtimeRoot: string): NonNullable<AiRunContext['renderWordPreview']> {
  let ready: Promise<string> | undefined
  const run = promisify(execFile)
  async function prepare() {
    const directory = path.join(runtimeRoot, 'word-preview')
    const { build } = await import('vite')
    await run(process.execPath, ['scripts/build/superdoc-assets.mjs'])
    await build({
      configFile: false,
      logLevel: 'error',
      build: {
        ssr: true,
        target: 'node22',
        outDir: directory,
        rollupOptions: {
          input: path.resolve('tests/harness/backend/wordPreviewHost.ts'),
          external: ['electron'],
          output: { format: 'cjs', entryFileNames: 'preview.cjs' }
        }
      }
    })
    await fs.mkdir(path.join(directory, 'out/renderer'), { recursive: true })
    await fs.symlink(
      path.resolve('src/renderer/public/superdoc'),
      path.join(directory, 'out/renderer/superdoc'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )
    return directory
  }
  return async (bytes, partnerId, page, signal) => {
    const directory = await (ready ??= prepare())
    const temp = await fs.mkdtemp(path.join(directory, 'request-'))
    const input = path.join(temp, 'input.docx')
    try {
      await fs.writeFile(input, bytes)
      const env = { ...process.env }
      delete env.ELECTRON_RUN_AS_NODE
      delete env.ELECTRON_RENDERER_URL
      await run(
        createRequire(import.meta.url)('electron') as string,
        [
          path.join(directory, 'preview.cjs'),
          input,
          partnerId,
          page?.toString() ?? '',
          '--user-data-dir=' + path.join(temp, 'profile')
        ],
        { env, signal, timeout: 70000 }
      )
      return JSON.parse(await fs.readFile(input + '.json', 'utf8'))
    } finally {
      await fs.rm(temp, { recursive: true, force: true, maxRetries: 3 })
    }
  }
}
