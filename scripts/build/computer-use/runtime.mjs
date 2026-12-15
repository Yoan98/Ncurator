import { stripSourceMapReferences } from '../package/strip-source-maps.mjs'
import fs from 'node:fs'
import path from 'node:path'

// Keep the pinned CLI and the dependency closure of the standalone profile only.
// The full CLI also depends on the office suite, voice models and the desktop UI.
const cliImports = new Set(
  [
    'app-boot',
    'cmdline',
    'home-paths',
    'http-proxy',
    'launch-environment',
    'official-bundles',
    'cua-mcp',
    'atomic-write'
  ].map((id) => '@deepseek-ai/dsh-' + id)
)
export function stageRuntime(work, dest, platform = process.platform) {
  work = path.resolve(work)
  const seen = new Set()
  const provider = platform === 'darwin' ? 'macos' : 'windows'
  const visit = (name, parent, optional = false) => {
    if (
      name.startsWith('@deepseek-ai/dsh-cua-') &&
      ['windows', 'macos'].includes(name.split('-').at(-1)) &&
      !name.endsWith(provider)
    )
      return
    let dir = parent
    while (!fs.existsSync(path.join(dir, 'node_modules', name, 'package.json'))) {
      if (dir === work) {
        if (optional) return
        throw new Error('Missing computer use dependency: ' + name)
      }
      dir = path.dirname(dir)
    }
    const folder = path.join(dir, 'node_modules', name)
    if (seen.has(folder)) return
    seen.add(folder)
    const pkg = JSON.parse(fs.readFileSync(path.join(folder, 'package.json'), 'utf8'))
    fs.cpSync(folder, path.join(dest, path.relative(work, folder)), {
      recursive: true,
      filter: (file) => {
        if (/\.(?:test|spec)\./.test(path.basename(file))) return false
        if (file === folder) return true
        const base = path.basename(file)
        if (
          name === 'node-pty' &&
          (base === 'third_party' ||
            (path.basename(path.dirname(file)) === 'prebuilds' &&
              base !== platform + '-' + process.arch))
        )
          return false
        if (name === 'yaml' && base === 'browser') return false
        if (name === 'yaml' && base === 'doc') return true
        if (
          /^(?:node_modules|test[s]?|__tests__|examples?|coverage|scripts|docs?|\.git.*|\.github|\.vscode|\.husky|\.bin|\.idea)$/i.test(
            base
          )
        )
          return false
        if (name.startsWith('@deepseek-ai/') && /^(?:src|native)$/.test(base)) return false
        if (fs.statSync(file).isDirectory()) return true
        if (/^(?:licen[cs]e|notice|copying)([.-].*)?$/i.test(base)) return true
        return (
          /\.(?:[cm]?js|json|ya?ml|wasm|node|dll|dylib|exe|dat|bin)$/.test(base) &&
          !/^(?:tsconfig|package-lock|pnpm-lock|pnpm-workspace|\.prettier|\.eslint)/.test(base)
        )
      }
    })
    const dependencies = {
      ...pkg.peerDependencies,
      ...pkg.dependencies,
      ...pkg.optionalDependencies
    }
    for (const dep of Object.keys(dependencies)) {
      if (
        name === '@deepseek-ai/dsh' &&
        dep.startsWith('@deepseek-ai/dsh-') &&
        !cliImports.has(dep)
      )
        continue
      if (pkg.peerDependenciesMeta?.[dep]?.optional && !pkg.dependencies?.[dep]) continue
      visit(dep, folder, !!pkg.optionalDependencies?.[dep] || !!pkg.peerDependencies?.[dep])
    }
  }
  visit('@deepseek-ai/dsh', work)
  visit('@deepseek-ai/dsh-cua-' + provider, work)
  stripSourceMapReferences(path.join(dest, 'node_modules'))
  const id = provider === 'macos' ? 'cua-mcp-provider' : 'cua-mcp-provider-windows'
  fs.writeFileSync(
    path.join(dest, 'provider.yml'),
    `- id: ${id}
  config:
    agentPreset: ptc
    helperPath: !!js process.env.NCURATOR_CUA_HELPER_PATH
    screenshotTarget:
      longEdge: 2048
      maxBytes: 2097152
    blockSystemInput: false
    requireSystemInputApproval: true
`
  )
  console.log('[computer-use] staged', seen.size, 'packages')
}
