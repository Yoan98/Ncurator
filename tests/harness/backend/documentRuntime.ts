import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { documentApiAssets, documentInputs } from '../../../scripts/build/runtime/document-api.mjs'
import { openDocumentCommands } from '../../../src/main/services/documentEngines/runtime/host'
import type { AiRunContext } from '../../../src/main/services/ai/types'

// Use production entry points in Node-backed graph tests. Resolve dependencies
// from the launcher directory only, never from a model's working directory.
export function documentRuntime(workspace: string) {
  let cli: Promise<string> | undefined
  async function bundle() {
    const { build } = await import('vite')
    const outDir = path.join(workspace, '.ncurator-test', 'document-runtime')
    await build({
      configFile: false,
      logLevel: 'error',
      plugins: [documentApiAssets()],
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
    const file = path.join(cwd, '.ncurator-test', 'script.mjs')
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
