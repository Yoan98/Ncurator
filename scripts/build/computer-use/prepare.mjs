import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { Client } from '@modelcontextprotocol/client'
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio'
import { buildMac, buildWindows, componentName } from './native.mjs'
import { stageRuntime } from './runtime.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const runtime = path.join(here, 'runtime')
const version = JSON.parse(fs.readFileSync(path.join(runtime, 'package.json'), 'utf8'))
  .dependencies['@deepseek-ai/dsh']
const mac = process.platform === 'darwin'
const target = process.platform + '-' + process.arch

// A successful import is insufficient. A change to Electron's Node/V8 fingerprint
// can prevent the embedded runtime or its program worker from starting.
export async function verifyComputerUse(dir, name = '馆长', command) {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'ncurator-cua-verify-'))
  const title = componentName(name)
  const helper = path.join(
    dir,
    'native',
    mac ? title + '.app/Contents/MacOS/NCuratorComputerUse' : title + '.exe'
  )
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

export async function prepareComputerUse(
  name = '馆长',
  dest = path.resolve('resources/computer-use')
) {
  if (!['darwin-arm64', 'win32-x64'].includes(target))
    throw new Error('Unsupported computer use platform: ' + target)
  const hash = createHash('sha256').update(target).update(name)
  for (const file of [
    '../package/strip-source-maps.mjs',
    'native.mjs',
    'ComputerUseMain.swift',
    'runtime.mjs',
    'prepare.mjs',
    'windows-json.patch',
    'runtime/package.json',
    'runtime/pnpm-lock.yaml'
  ])
    hash.update(fs.readFileSync(path.join(here, file)))
  hash.update(fs.readFileSync(mac ? 'build/icon.icns' : 'build/icon.ico'))
  const key = hash.digest('hex')
  const marker = path.join(dest, 'version')
  const electron = (await import('electron')).default
  if (fs.existsSync(marker) && fs.readFileSync(marker, 'utf8') === key) {
    await verifyComputerUse(dest, name, electron)
    return
  }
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
    if (mac) buildMac(work, native, name)
    else buildWindows(work, native, name, version)
    stageRuntime(work, path.join(work, 'out'))
    fs.rmSync(dest, { force: true, recursive: true })
    fs.cpSync(path.join(work, 'out'), dest, { recursive: true })
    await verifyComputerUse(dest, name, electron)
    fs.writeFileSync(marker, key)
  } finally {
    fs.rmSync(work, { recursive: true, force: true, maxRetries: 3 })
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await prepareComputerUse()
