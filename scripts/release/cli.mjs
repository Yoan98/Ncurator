import { spawn } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'

const ROOT = process.cwd()
const [action = '', ...args] = process.argv.slice(2)

const USAGE = `CubeBun 发布入口

用法:
  pnpm release tag --platform <mac|windows> --version <x.y.z> --notes-file <path>
      预检并打 Tag：分支、版本、双语日志、迁移锁、typecheck、check:docs、check:tests、全部 Unit，
      然后提交版本号、创建 annotated Tag 并推送。不构建候选包。

  pnpm release prepare --tag <tag>
      从 Tag 导出干净源码，构建候选包与安装包，固化身份，不上传。

  pnpm release test --tag <tag> [--prd <编号> ...] [--evals <EV-编号> ...] [--case <caseId> ...] [--consent] [--test-commit <ref>] [--fresh-knowledge-cache]
      候选包安装态回归。两项固定缓存门槛始终执行；所选范围在其之上叠加。
      不传任何范围即只跑两项固定缓存门槛。--evals 为源码级契约回归，结果写独立证据。

  pnpm release publish --tag <tag>
      发布已验证候选包，需要 NCURATOR_ALLOW_LIVE_PUBLISH。

  pnpm release abort --tag <tag>
      删除未上线 Tag、GitHub 草稿与本地候选，需要 NCURATOR_ALLOW_ABORT_TAG。

  pnpm release inspect --tag <tag>
      只读盘点 Tag、候选状态、GitHub 权限与 COS 当前版本。

  pnpm release doctor
      检查本机发布环境。

  pnpm release sign
      导入 macOS 签名证书。

选项:
  -h, --help   显示本帮助并退出
`

const helpFlags = new Set(['--help', '-h'])
if (!action || helpFlags.has(action)) {
  process.stdout.write(USAGE)
  process.exit(action ? 0 : 2)
}

const valueAfter = (args, name) => {
  const index = args.indexOf(name)
  if (index < 0) return ''
  return args[index + 1] || ''
}

const scriptFor = (name, tag) => {
  if (tag.startsWith('mac-v')) return path.join(ROOT, 'scripts/release/macos.mjs')
  if (tag.startsWith('windows-v')) return path.join(ROOT, 'scripts/release/windows.mjs')
  throw new Error(`unsupported release tag: ${tag}`)
}

const run = (script, scriptArgs) =>
  new Promise((resolve) => {
    const scriptPath = path.isAbsolute(script) ? script : path.join(ROOT, 'scripts/release', script)
    const child = spawn(process.execPath, [scriptPath, ...scriptArgs], {
      cwd: ROOT,
      env: process.env,
      stdio: 'inherit'
    })
    child.once('error', () => resolve(1))
    child.once('exit', (code) => resolve(code ?? 1))
  })

let code = 0
if (action === 'tag') {
  code = await run('prepare.mjs', args)
} else if (action === 'prepare') {
  const tag = valueAfter(args, '--tag')
  code = await run(scriptFor('macos.mjs', tag), ['--tag', tag, '--prepare-only', ...args.filter((a, i) => args[i] !== '--tag' && args[i - 1] !== '--tag')])
} else if (action === 'test') {
  const tag = valueAfter(args, '--tag')
  code = await run(scriptFor('macos.mjs', tag), ['--tag', tag, '--test-only', ...args.filter((a, i) => args[i] !== '--tag' && args[i - 1] !== '--tag')])
} else if (action === 'publish') {
  const tag = valueAfter(args, '--tag')
  code = await run(scriptFor('macos.mjs', tag), ['--tag', tag, '--publish-only', ...args.filter((a, i) => args[i] !== '--tag' && args[i - 1] !== '--tag')])
} else if (action === 'abort') {
  code = await run('abort.mjs', args)
} else if (action === 'inspect') {
  code = await run('prepublish-inventory.mjs', args)
} else if (action === 'doctor') {
  code = await run('doctor.mjs', args)
} else if (action === 'sign') {
  code = await run('setup-macos-signing.mjs', args)
} else {
  process.stderr.write(`unknown release action: ${action}\n\n${USAGE}`)
  code = 2
}
process.exit(code)
