import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { buildMac, resolveSwiftCompiler } from './macos.mjs'
import { buildWindows, resolveDotnet } from './windows.mjs'
import { stageRuntime } from './runtime.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)
const components = require('../../../src/main/services/computerUse/components.json')
const runtime = path.join(here, 'runtime')
const version = JSON.parse(fs.readFileSync(path.join(runtime, 'package.json'), 'utf8'))
  .dependencies['@deepseek-ai/dsh']
const mac = process.platform === 'darwin'
const target = process.platform + '-' + process.arch
const supported = ['darwin-arm64', 'win32-x64'].includes(target)
const helperPath = (dir, title) =>
  path.join(dir, 'native', mac ? title + '.app/Contents/MacOS/NCuratorComputerUse' : title + '.exe')

// A successful import is insufficient. A change to Electron's Node/V8 fingerprint
// can prevent the embedded runtime or its program worker from starting.
export async function verifyComputerUse(dir, variant, command) {
  const { Client } = await import('@modelcontextprotocol/client')
  const { StdioClientTransport } = await import('@modelcontextprotocol/client/stdio')
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ncurator-cua-verify-'))
  const { title } = components[variant]
  const helper = helperPath(dir, title)
  const client = new Client(
    { name: 'ncurator', version: '1' },
    { versionNegotiation: { mode: 'legacy' } }
  )
  try {
    fs.accessSync(helper, fs.constants.X_OK)
    if (mac)
      execFileSync('codesign', [
        '--verify',
        '--deep',
        '--strict',
        path.join(dir, 'native', title + '.app')
      ])
    const transport = new StdioClientTransport({
      command: command || (await import('electron')).default,
      args: [
        '--expose-internals',
        path.join(dir, 'node_modules/@deepseek-ai/dsh/lib/bin.js'),
        '--profile',
        'cua-mcp',
        '--patch',
        path.join(dir, 'provider.yml')
      ],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        DSH_HOME: sandbox,
        DSH_CUA_WORKSPACE: path.join(sandbox, 'work'),
        DSH_CUA_CONSENT: 'elicit',
        DSH_PERMISSION_MODE: 'workspace-write',
        NCURATOR_CUA_HELPER_PATH: helper
      },
      cwd: sandbox
    })
    await client.connect(transport)
    const ref = await client.callTool({ name: 'cua_get_api_reference', arguments: {} })
    const test = await client.callTool({
      name: 'cua_run_code',
      arguments: { code: 'inspect(6 * 7)', description: 'Runtime check' }
    })
    if (
      ref.isError ||
      test.isError ||
      !ref.content.some((x) => x.type === 'text' && x.text.includes('cua.getApp')) ||
      !test.content.some((x) => x.type === 'text' && x.text.trim() === '42')
    )
      throw new Error('Invalid computer use runtime')
  } finally {
    await client.close()
    fs.rmSync(sandbox, { recursive: true, force: true, maxRetries: 3 })
  }
}

export function computerUseBuildKey(variant, compilerVersion = '') {
  const hash = createHash('sha256')
    .update(target)
    .update(process.version)
    .update(compilerVersion)
    .update(process.env.npm_config_user_agent || '')
    .update(variant)
    .update(components[variant].title)
    .update(require('electron/package.json').version)
  for (const file of [
    '../package/strip-source-maps.mjs',
    'native.mjs',
    mac ? 'macos.mjs' : 'windows.mjs',
    'runtime.mjs',
    'prepare.mjs',
    mac ? 'ComputerUseMain.swift' : 'windows-json.patch',
    'runtime/package.json',
    'runtime/pnpm-lock.yaml'
  ])
    hash.update(fs.readFileSync(path.join(here, file)))
  hash.update(fs.readFileSync(mac ? 'build/icon.icns' : 'build/icon.ico'))
  return hash.digest('hex')
}

// Only inspect local inputs and entry points on a normal dev launch. The expensive
// Electron + native runtime smoke test belongs to builds and explicit verification.
export function computerUseCacheIssue(dir, variant, key) {
  const { title } = components[variant]
  const helper = helperPath(dir, title)
  const packages = path.join(dir, 'node_modules/@deepseek-ai')
  try {
    const marker = path.join(dir, 'version')
    if (!fs.existsSync(marker)) return '首次构建或缺少缓存'
    if (fs.readFileSync(marker, 'utf8') !== key) return '构建输入已变化'
    fs.accessSync(helper, fs.constants.X_OK)
    const files = [
      helper,
      path.join(dir, 'provider.yml'),
      path.join(packages, 'dsh/lib/bin.js'),
      path.join(packages, mac ? 'dsh-cua-macos/lib/index.js' : 'dsh-cua-windows/lib/index.js')
    ]
    if (mac) {
      const contents = path.join(dir, 'native', title + '.app/Contents')
      files.push(
        path.join(contents, 'Info.plist'),
        path.join(contents, 'Helpers/NCuratorWindowCapture')
      )
    }
    const complete = files.every((file) => {
      const stat = fs.statSync(file, { throwIfNoEntry: false })
      return stat?.isFile() && stat.size > 0
    })
    return complete ? null : '组件文件缺失或为空'
  } catch {
    return '组件文件缺失或不可用'
  }
}

export async function ensureDevelopmentComputerUse() {
  if (!supported) return
  await prepareComputerUse('development', { verifyCached: false })
}

export async function prepareComputerUse(
  variant,
  { dest = path.resolve('resources', components[variant].directory), verifyCached = true } = {}
) {
  if (!supported) throw new Error('Unsupported computer use platform: ' + target)
  const compilerVersion =
    variant === 'development'
      ? ''
      : execFileSync(mac ? resolveSwiftCompiler(process.cwd()) : resolveDotnet(), ['--version'], {
          encoding: 'utf8'
        }).trim()
  const key = computerUseBuildKey(variant, compilerVersion)
  let reason = computerUseCacheIssue(dest, variant, key)
  if (!reason) {
    try {
      if (verifyCached) await verifyComputerUse(dest, variant)
      console.log('[computer-use] 已复用', components[variant].title)
      return
    } catch (error) {
      reason = '缓存验证失败 ' + error.message
    }
  }
  const { title } = components[variant]
  const started = performance.now()
  const seconds = () => ((performance.now() - started) / 1000).toFixed(1)
  console.log(`[computer-use] ${title} · ${reason}，正在准备依赖…`)
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ncurator-cua-build-'))
  try {
    fs.cpSync(runtime, work, { recursive: true })
    const args = [
      'install',
      '--prod',
      '--ignore-scripts',
      '--frozen-lockfile',
      '--config.node-linker=hoisted'
    ]
    const pnpm = process.env.npm_execpath
    if (pnpm && /pnpm(?:\.c?js)?$/.test(pnpm))
      execFileSync(process.execPath, [pnpm, ...args], { cwd: work, stdio: 'inherit' })
    else execFileSync(mac ? 'pnpm' : 'pnpm.cmd', args, { cwd: work, shell: !mac, stdio: 'inherit' })
    const native = path.join(work, 'out/native')
    console.log(`[computer-use] 正在编译原生组件（${mac ? 'Swift' : '.NET'}）…`)
    if (mac) await buildMac(work, native, title, variant === 'development')
    else buildWindows(work, native, title, version, variant)
    console.log(`[computer-use] 正在整理运行文件并验证组件（已用 ${seconds()} 秒）…`)
    stageRuntime(work, path.join(work, 'out'))
    await verifyComputerUse(path.join(work, 'out'), variant)
    fs.rmSync(dest, { force: true, recursive: true })
    fs.cpSync(path.join(work, 'out'), dest, { recursive: true })
    fs.writeFileSync(path.join(dest, 'version'), key)
    console.log(`[computer-use] ${title}已就绪，用时 ${seconds()} 秒`)
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await prepareComputerUse('development')
