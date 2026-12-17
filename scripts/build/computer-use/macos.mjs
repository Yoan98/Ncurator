import { execFile, execFileSync } from 'node:child_process'
import { cpSync, existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { change } from './native.mjs'

export function resolveSwiftCompiler(root, override = process.env.NCURATOR_SWIFT) {
  const configured = override?.trim()
  if (configured) return configured.includes('/') ? path.resolve(root, configured) : configured
  const localSwift = path.join(root, '.runvenv/swift/usr/bin/swift')
  return existsSync(localSwift) ? localSwift : 'swift'
}

export async function buildMac(work, dest, name, development) {
  // npm supplies both Swift projects and the frame-forwarding SDK, pinned by integrity.
  const native = path.join(work, 'packages/cua-macos/native')
  for (const project of ['cua-macos', 'app-cast']) {
    cpSync(
      path.join(work, 'node_modules/@deepseek-ai/dsh-' + project, 'native'),
      path.join(work, 'packages', project, 'native'),
      { recursive: true, filter: (file) => path.basename(file) !== 'bin' }
    )
  }
  const edit = (file, values) => change(path.join(native, file), values)
  const names = { 'DSH Computer Use': name, 'dsh-cua-native': 'NCuratorComputerUse' }
  edit('Info.plist', {
    ...names,
    'DSHComputerUse.icns': 'NCuratorComputerUse.icns',
    'com.deepseek.harness.computer-use': development
      ? 'com.yoan.ncurator.computeruse.dev'
      : 'com.yoan.ncurator.computeruse'
  })
  const compiler = resolveSwiftCompiler(process.cwd())
  const swift = execFileSync(compiler, ['--version'], {
    encoding: 'utf8'
  })
  if (!/Swift version (?:[6-9]|\d{2,})\./.test(swift))
    throw new Error('Swift 6 or later required. Set NCURATOR_SWIFT to the Swift 6 executable.')
  // Swift 6.0/6.1 ship older AppKit concurrency annotations than upstream uses.
  edit('Package.swift', {
    'dsh-cua-native': 'NCuratorComputerUse',
    ...(/Swift version 6\.[01]\./.test(swift)
      ? { 'swiftLanguageModes: [.v6]': 'swiftLanguageModes: [.v5]' }
      : {})
  })
  // Only swap the entry point in the temporary build tree. The upstream server,
  // proxy and permission protocol run unchanged for every normal invocation.
  edit('Sources/CuaNative/Main.swift', { '@main enum CuaNativeMain': 'enum CuaNativeMain' })
  cpSync(
    fileURLToPath(new URL('./ComputerUseMain.swift', import.meta.url)),
    path.join(native, 'Sources/CuaNative/ComputerUseMain.swift')
  )
  edit('Sources/CuaNative/StandaloneApplication.swift', {
    'DeepSeek Harness/Computer Use': development
      ? 'ncurator-dev/Computer Use'
      : 'ncurator/Computer Use',
    'dsh-cua-native': 'NCuratorComputerUse'
  })
  edit('Sources/CuaNative/SharedHelperRuntime.swift', names)
  edit('Sources/CuaNative/CompanionLaunch.swift', {
    'Contents/Helpers/dsh-app-cast-helper': 'Contents/Helpers/NCuratorWindowCapture'
  })
  // Keep SDK modules across temporary development builds. Project objects stay isolated.
  const moduleCache = path.resolve('node_modules/.cache/computer-use/swift-modules')
  edit('build_app.py', {
    ...names,
    'Contents/Helpers/dsh-app-cast-helper': 'Contents/Helpers/NCuratorWindowCapture',
    'DSHComputerUse.icns': 'NCuratorComputerUse.icns',
    // Skip whole-module optimization only for the local development helper.
    ...(development
      ? {
          '"--configuration", "release"': `"--configuration", "debug", "-Xswiftc", "-module-cache-path", "-Xswiftc", ${JSON.stringify(moduleCache)}`,
          '"release/NCuratorComputerUse"': '"debug/NCuratorComputerUse"'
        }
      : {}),
    '"/usr/bin/xcrun", "swift", "build"': 'os.environ.get("NCURATOR_SWIFT", "swift"), "build"'
  })
  cpSync('build/icon.icns', path.join(native, 'NCuratorComputerUse.icns'))
  // The outer Electron release signer signs nested code with the distribution identity.
  const start = performance.now()
  const progress = setInterval(() => {
    console.log(
      `[computer-use] Swift 编译和签名中，已用 ${Math.round((performance.now() - start) / 1000)} 秒…`
    )
  }, 5000)
  try {
    const { stdout } = await promisify(execFile)(
      'python3',
      [path.join(native, 'build_app.py'), '--arch', 'arm64'],
      {
        env: {
          ...process.env,
          NCURATOR_SWIFT: compiler,
          SDKROOT: execFileSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' }).trim()
        }
      }
    )
    const binary = stdout.trim().split('\n').at(-1)
    const app = path.join(dest, name + '.app')
    cpSync(path.resolve(binary, '../../..'), app, { recursive: true })
    execFileSync('codesign', ['--verify', '--strict', '--deep', app])
  } finally {
    clearInterval(progress)
  }
}
