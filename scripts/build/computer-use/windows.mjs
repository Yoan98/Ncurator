import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { change } from './native.mjs'

export function resolveDotnet() {
  const local = path.resolve('.runvenv/dotnet/dotnet.exe')
  return process.env.NCURATOR_DOTNET || (existsSync(local) ? local : 'dotnet')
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
    resolveDotnet(),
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
