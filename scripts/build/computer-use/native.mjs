import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const change = (file, replacements) => {
  let source = readFileSync(file, 'utf8')
  for (const [original, value] of Object.entries(replacements)) {
    if (!source.includes(original))
      throw new Error('Review computer use branding in ' + file + ': ' + original)
    source = source.replaceAll(original, value)
  }
  writeFileSync(file, source)
}

export function resolveSwiftCompiler(root, override = process.env.NCURATOR_SWIFT) {
  const configured = override?.trim()
  if (configured) return configured.includes('/') ? path.resolve(root, configured) : configured
  const localSwift = path.join(root, '.runvenv/swift/usr/bin/swift')
  return existsSync(localSwift) ? localSwift : 'swift'
}

export function buildMac(work, dest, name, development) {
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
  edit('build_app.py', {
    ...names,
    'Contents/Helpers/dsh-app-cast-helper': 'Contents/Helpers/NCuratorWindowCapture',
    'DSHComputerUse.icns': 'NCuratorComputerUse.icns',
    '"/usr/bin/xcrun", "swift", "build"': 'os.environ.get("NCURATOR_SWIFT", "swift"), "build"'
  })
  cpSync('build/icon.icns', path.join(native, 'NCuratorComputerUse.icns'))
  // The outer Electron release signer signs nested code with the distribution identity.
  const binary = execFileSync('python3', [path.join(native, 'build_app.py'), '--arch', 'arm64'], {
    env: {
      ...process.env,
      NCURATOR_SWIFT: compiler,
      SDKROOT: execFileSync('xcrun', ['--show-sdk-path'], { encoding: 'utf8' }).trim()
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit']
  })
    .trim()
    .split('\n')
    .at(-1)
  const app = path.join(dest, name + '.app')
  cpSync(path.resolve(binary, '../../..'), app, { recursive: true })
  execFileSync('codesign', ['--verify', '--strict', '--deep', app])
}

export function buildWindows(work, dest, title, version, variant) {
  const git = (...args) => execFileSync('git', args, { cwd: work, encoding: 'utf8' }).trim()
  const upstream = path.join(work, 'upstream')
  const project = 'packages/computer-use/cua-windows/native'
  git(
    'clone',
    '--config',
    'core.autocrlf=false',
    '--depth',
    '1',
    '--filter=blob:none',
    '--sparse',
    '--branch',
    'dsh-v' + version,
    'https://github.com/deepseek-ai/deepseek-harness.git',
    upstream
  )
  if (git('-C', upstream, 'rev-parse', 'HEAD') !== '3c8592f5417a5cb74e52832ac656260f3a3b58ee')
    throw new Error('Review Windows helper source revision')
  git('-C', upstream, 'sparse-checkout', 'set', project)
  // NuGet flagged the upstream 11.0.0 JSON dependency. Keep both restored graphs locked.
  git('-C', upstream, 'apply', path.resolve('scripts/build/computer-use/windows-json.patch'))
  const entry = path.join(upstream, project, 'entry')
  const name = variant === 'international' ? 'NCurator' : '馆长'
  cpSync('build/icon.ico', path.join(entry, 'app.ico'))
  change(path.join(entry, 'CuaWindows.csproj'), {
    '<AssemblyName>dsh-cua-windows</AssemblyName>': `<AssemblyName>${title}</AssemblyName>
    <Product>${name}</Product>
    <Company>${name}</Company>
    <AssemblyTitle>${title}</AssemblyTitle>
    <ApplicationIcon>app.ico</ApplicationIcon>`
  })
  change(path.join(entry, 'app.manifest'), {
    'DeepSeek.Cua.Windows':
      variant === 'development' ? 'NCurator.ComputerUse.Dev' : 'NCurator.ComputerUse'
  })
  for (const file of ['DesktopSession.cs', 'NativeExceptionLog.cs'])
    change(path.join(entry, file), { 'dsh-cua-windows': title })
  mkdirSync(dest, { recursive: true })
  execFileSync(
    'dotnet',
    [
      'publish',
      'CuaWindows.csproj',
      '--source',
      'https://api.nuget.org/v3/index.json',
      '-c',
      'Release',
      '-r',
      'win-x64',
      '-p:RestoreLockedMode=true',
      '-p:PlatformTarget=x64',
      '-p:DebugSymbols=false',
      '-p:DebugType=None',
      '-o',
      dest
    ],
    { cwd: entry, stdio: 'inherit' }
  )
}
