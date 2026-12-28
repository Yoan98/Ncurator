import { execFileSync } from 'node:child_process'
import { readTestCaseIds, resolveString, stringConstants } from './case-ids.mjs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'

const ROOT = process.cwd()
const CASE_ROOT = path.join(ROOT, 'tests', 'case')
const PLAN_ROOT = path.join(ROOT, 'doc', 'test-plan')
const PRD_ROOT = path.join(ROOT, 'doc', 'prd')
const DOMAIN_RULES = {
  account: { type: 'e2e', prd: 'account.md', acPrefixes: ['ACC'] },
  ai: { type: 'backend', plan: 'ai-test.md' },
  knowledge: { type: 'backend', plan: 'knowledge-test.md' },
  settings: { type: 'e2e', prd: 'settings.md', acPrefixes: ['SET'] },
  workbench: {
    type: 'e2e',
    prd: 'workbench.md',
    acPrefixes: ['WB', 'ST']
  },
  unit: { type: 'backend' }
}

// References register acceptance ownership; they do not prove assertion coverage.
const acceptanceReferences = (source, prefixes) => {
  const text = source.replaceAll('`', '')
  const pattern = new RegExp(`\\b((?:${prefixes.join('|')})-[A-Z0-9-]+)-AC(\\d+)\\b`, 'gu')
  const references = new Set()
  for (const match of text.matchAll(pattern)) {
    const requirement = match[1]
    let last = Number(match[2])
    references.add(`${requirement}-AC${last}`)
    let tail = text.slice(match.index + match[0].length)
    const continuation = new RegExp(`^\\s*(/|、|至|到|–|—)\\s*(?:${requirement}-)?AC(\\d+)\\b`, 'u')
    for (let next = tail.match(continuation); next; next = tail.match(continuation)) {
      const end = Number(next[2])
      if (['至', '到', '–', '—'].includes(next[1])) {
        if (end < last || end - last > 1000) throw new Error(`无效验收范围：${match[0]}${next[0]}`)
        for (let number = last; number <= end; number++)
          references.add(`${requirement}-AC${number}`)
      } else {
        references.add(`${requirement}-AC${end}`)
      }
      last = end
      tail = tail.slice(next[0].length)
    }
  }
  return references
}

const validateAcceptanceDeclarations = (rule, prd, failures) => {
  const requirements = new Map()
  const declarations = new Set()
  let current
  for (const line of prd.split(/\r?\n/u)) {
    if (line.startsWith('#')) {
      current = line.match(/^#{3,4} ([A-Z0-9-]+-\d{3})\s/u)?.[1]
      if (!current) continue
      if (!rule.acPrefixes.includes(current.split('-')[0])) {
        failures.push(`${rule.prd}: 需求前缀错误 ${current}`)
      }
      if (requirements.has(current)) failures.push(`${rule.prd}: 重复需求编号 ${current}`)
      requirements.set(current, 0)
      continue
    }
    const match = line.match(/^\s*- `(([A-Z0-9-]+)-AC[1-9]\d*)`\s*\S/u)
    if (!match) continue
    const [, id, owner] = match
    if (current !== owner) failures.push(`${rule.prd}: ${id} 应位于 ${owner} 下`)
    else requirements.set(owner, requirements.get(owner) + 1)
    if (declarations.has(id)) failures.push(`${rule.prd}: 重复验收编号 ${id}`)
    declarations.add(id)
  }
  if (!declarations.size) failures.push(`${rule.prd}: 没有验收项`)
  for (const [id, count] of requirements) {
    if (!count) failures.push(`${rule.prd}: ${id} 没有验收项`)
  }
  for (const id of acceptanceReferences(prd, rule.acPrefixes)) {
    if (!declarations.has(id)) failures.push(`${rule.prd}: 未定义验收编号 ${id}`)
  }
  return declarations
}

const walk = async (directory, allowMissing = false) => {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch (error) {
    if (allowMissing && error.code === 'ENOENT') return []
    throw error
  }
  const files = []
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name)
    if (entry.isDirectory()) files.push(...(await walk(entryPath)))
    else if (entry.isFile() && entry.name.endsWith('.test.ts')) files.push(entryPath)
  }
  return files
}

const writeOperations = new Set([
  'writeFile',
  'appendFile',
  'writeFileSync',
  'appendFileSync',
  'mkdir',
  'mkdirSync',
  'rm',
  'rmSync',
  'rmdir',
  'rmdirSync',
  'rename',
  'renameSync',
  'unlink',
  'unlinkSync'
])
const destinationOperations = new Set([
  'copyFile',
  'copyFileSync',
  'cp',
  'cpSync',
  'symlink',
  'symlinkSync',
  'rename',
  'renameSync'
])

// Restrict each path check to its own expression, including files without semicolons.
function checkFixtureWrites(tree, failures) {
  const paths = new Set()
  const targets = []
  function visit(node) {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      if (fixtureLiteral(node.initializer.getText())) paths.add(node.name.text)
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression
      const name = ts.isPropertyAccessExpression(callee) ? callee.name.text : callee.getText()
      // A rename modifies both paths. Copying a fixture into a workspace is read-only at source.
      if (writeOperations.has(name) && node.arguments[0]) targets.push(node.arguments[0])
      if (destinationOperations.has(name) && node.arguments[1]) targets.push(node.arguments[1])
    }
    ts.forEachChild(node, visit)
  }
  const fixtureLiteral = (text) =>
    text.includes('tests/fixtures') ||
    /path\.(?:resolve|join)\(\s*(?:['"`][^'"`,)]*['"`]\s*,\s*)?['"`]fixtures['"`]/u.test(text)
  const referencesFixture = (node) =>
    (ts.isIdentifier(node) && paths.has(node.text)) || ts.forEachChild(node, referencesFixture)
  visit(tree)
  for (const target of targets) {
    const text = target.getText()
    if (/\bgetFixtureWorkspacePath\b/u.test(text)) continue
    if (fixtureLiteral(text) || referencesFixture(target)) {
      failures.push(
        `${tree.fileName}: 禁止向 tests/fixtures/** 写入或修改（fixture 只读，需要写入时复制到隔离 workspace）：${text.slice(0, 100)}`
      )
    }
  }
}

// Read the literal metadata on each invocation. Never run the app or count IDs in comments.
function readAcceptance(tree, constants, failures) {
  const { fileName: file, text: source } = tree
  const byCase = new Map()
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText()
      if (
        /^(it|test|describe)\.(skip|todo|only)$/u.test(call) ||
        (['it', 'test', 'describe'].includes(call) &&
          node.arguments.some(
            (arg) =>
              ts.isObjectLiteralExpression(arg) &&
              arg.properties.some(
                (p) =>
                  ts.isPropertyAssignment(p) &&
                  p.name.getText() === 'skip' &&
                  p.initializer.kind === ts.SyntaxKind.TrueKeyword
              )
          ))
      ) {
        failures.push(`${file}: 产品 E2E 不允许固定跳过或只执行单个用例`)
      }
    }
    if (ts.isCallExpression(node) && node.expression.getText() === 'runE2ECase') {
      const arg = node.arguments[0]
      const properties = arg && ts.isObjectLiteralExpression(arg) ? arg.properties : []
      const field = (key) =>
        properties.find((p) => ts.isPropertyAssignment(p) && p.name.getText() === key)?.initializer
      const id = resolveString(field('caseId')?.getText() ?? '', constants)
      const entries = field('acceptance')
      if (
        !id ||
        !entries ||
        !ts.isArrayLiteralExpression(entries) ||
        !entries.elements.every(ts.isStringLiteral)
      ) {
        failures.push(`${file}: runE2ECase 需要明确的 caseId 和字面量 acceptance 数组`)
      } else {
        const refs = entries.elements.map((entry) => entry.text)
        if (refs.length === 0 && !/\/\/\s*\S/u.test(source.slice(entries.end).split('\n', 1)[0]))
          failures.push(`${file}: ${id} 空验收数组须同行说明独立工程门槛`)
        if (new Set(refs).size !== refs.length) failures.push(`${file}: ${id} 重复验收编号`)
        byCase.set(id, new Set([...(byCase.get(id) ?? []), ...refs]))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return byCase
}

// Compare only changed files. The base revision supplies the prior links, not a stored gap list.
const base = process.argv.find((arg) => arg.startsWith('--base='))?.slice(7)
const git = (...args) => execFileSync('git', args, { encoding: 'utf8', maxBuffer: 8 * 1024 ** 2 })
function checkNewGaps(domain, rule, gaps) {
  if (!base || !gaps.length) return
  const prd = git('show', `${base}:doc/prd/${rule.prd}`)
  const original = validateAcceptanceDeclarations(rule, prd, [])
  const removed = new Set()
  const changed = git(
    'diff',
    '--no-renames',
    '--name-only',
    '-z',
    '--diff-filter=MD',
    base,
    '--',
    `tests/case/${domain}`
  )
  for (const file of changed.split('\0').filter((name) => name.endsWith('.e2e.test.ts'))) {
    const source = git('show', `${base}:${file}`)
    for (const refs of readAcceptance(
      ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true),
      stringConstants(source),
      []
    ).values())
      for (const ref of refs) removed.add(ref)
  }
  for (const id of gaps) {
    if (!original.has(id) || removed.has(id)) failures.push(`${rule.prd}: 新增 E2E 关联缺口 ${id}`)
  }
}

const failures = []
const summaries = []
const runnableCases = new Set()
const commands = []
const showGaps = process.argv.includes('--gaps')

for (const [domain, rule] of Object.entries(DOMAIN_RULES)) {
  const domainRoot = path.join(CASE_ROOT, domain)
  const files = await walk(domainRoot, domain === 'account')
  const actualCaseIds = []
  const declared = rule.prd
    ? validateAcceptanceDeclarations(
        rule,
        await readFile(path.join(PRD_ROOT, rule.prd), 'utf8'),
        failures
      )
    : null
  const linked = new Set()

  for (const filePath of files) {
    const source = await readFile(filePath, 'utf8')
    const relativePath = path.relative(ROOT, filePath)
    const tree = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true)
    const relativeParts = path.relative(domainRoot, filePath).split(path.sep)
    const expectedSuite = relativeParts.length > 1 ? relativeParts[0] : null
    const isE2E = filePath.endsWith('.e2e.test.ts')
    const constants = stringConstants(source)
    const caseIds = readTestCaseIds(filePath, source, constants)
    actualCaseIds.push(...caseIds)
    if (domain === 'unit') {
      runnableCases.add(path.basename(filePath, '.test.ts'))
    } else {
      for (const id of caseIds) runnableCases.add(id)
    }

    if (rule.type === 'e2e' && !isE2E) failures.push(`${relativePath}: ${domain} 只允许 E2E 测试`)
    if (rule.type === 'backend' && isE2E)
      failures.push(`${relativePath}: ${domain} 只允许 backend 测试`)
    for (const match of source.matchAll(/\bknowledge\s*:\s*['"]([^'"]+)['"]/gu)) {
      if (!['none', 'cached', 'cold'].includes(match[1]))
        failures.push(`${relativePath}: unsupported knowledge policy ${match[1]}`)
    }
    if (declared && isE2E) {
      const acceptance = readAcceptance(tree, constants, failures)
      for (const id of caseIds) {
        const refs = acceptance.get(id)
        if (!refs || (!refs.size && domain === 'account'))
          failures.push(`${relativePath}: ${id} 缺少验收关联`)
        for (const ref of refs ?? []) {
          if (!declared.has(ref)) failures.push(`${relativePath}: ${id} 引用了不存在的 ${ref}`)
          linked.add(ref)
          if (process.argv.includes('--links')) console.log(`${id} ${ref}`)
        }
      }
    }
    if (isE2E) {
      const executionValues = [...source.matchAll(/\bexecution\s*:\s*['"]([^'"]+)['"]/gu)].map(
        (match) => match[1]
      )
      for (const execution of executionValues) {
        if (!['normal', 'live', 'exclusive'].includes(execution)) {
          failures.push(`${relativePath}: unsupported E2E execution class ${execution}`)
        }
      }
      if (new Set(executionValues).size > 1) {
        failures.push(`${relativePath}: one E2E file cannot mix execution classes`)
      }
    }
    if (
      domain === 'unit' &&
      (source.includes('src/renderer') || /@vitest-environment\s+jsdom/u.test(source))
    ) {
      failures.push(`${relativePath}: Unit 不允许 Renderer 或 jsdom`)
    }
    if (domain === 'unit' && /\bcreate[A-Za-z0-9]+ToolRuntime\b/u.test(source)) {
      failures.push(
        `${relativePath}: 完整生产工具 runtime 流程必须放到 ai/tool，不允许由 Unit 直接拥有`
      )
    }
    checkFixtureWrites(tree, failures)
    const isAiLive = relativePath.split(path.sep).join('/').includes('tests/case/ai/human/live/')
    if ((domain === 'ai' || domain === 'knowledge') && /\bvi\.(?:fn|mock|spyOn)\b/u.test(source)) {
      failures.push(
        `${relativePath}: 正式 backend 禁止 vi.fn / vi.mock / vi.spyOn，假对象只属于 unit`
      )
    }
    if (isAiLive) {
      const prohibited = [
        ['skipped live result', /\bskipped\s*:/u],
        ['live config probe', /\bhasLiveLlmConfigInEnv\b/u],
        [
          'LLM scripted override',
          /\bstructuredOutputScript\b|\bllmScript\b|\bchatStructuredOverride\b/u
        ],
        ['case score gate', /\bscoreParts\b|\bruntime\.assertThat\(\s*score\b/u]
      ]
      for (const [label, pattern] of prohibited) {
        if (pattern.test(source)) failures.push(`${relativePath}: live 不允许 ${label}`)
      }
      if (!/\bloadLiveLlmConfigFromEnv\b|\brunBackendCase\b/u.test(source)) {
        failures.push(`${relativePath}: live 必须走严格 env runner`)
      }
    }

    if (domain !== 'unit') {
      const declaredDomains = [...source.matchAll(/\bdomain\s*:\s*['"]([^'"]+)['"]/gu)].map(
        (match) => match[1]
      )
      for (const declaredDomain of declaredDomains) {
        if (!(declaredDomain in DOMAIN_RULES)) {
          failures.push(`${relativePath}: domain ${declaredDomain} 不在允许列表中`)
        } else if (declaredDomain !== domain) {
          failures.push(`${relativePath}: domain ${declaredDomain} 与目录 ${domain} 不一致`)
        }
      }
      const declaredSuites = [...source.matchAll(/\bsuite\s*:\s*['"]([^'"]+)['"]/gu)].map(
        (match) => match[1]
      )
      if (expectedSuite) {
        for (const suite of declaredSuites) {
          if (suite !== expectedSuite) {
            failures.push(`${relativePath}: suite ${suite} 与目录 ${expectedSuite} 不一致`)
          }
        }
      }

      const itMatches = [...source.matchAll(/\bit\s*\(\s*([^,\n]+)/gu)]
      const itCaseIds = itMatches.map((match) => resolveString(match[1], constants)).filter(Boolean)
      const hasDynamicIt = itMatches.length > itCaseIds.length
      for (const itCaseId of itCaseIds) {
        if (!caseIds.includes(itCaseId)) {
          failures.push(`${relativePath}: 外层 it 名称 ${itCaseId} 没有对应 caseId`)
        }
      }
      for (const caseId of caseIds) {
        if (!itCaseIds.includes(caseId) && !hasDynamicIt) {
          failures.push(`${relativePath}: caseId ${caseId} 与外层 it 名称不一致`)
        }
      }
      const runnerName = rule.type === 'e2e' ? 'runE2ECase' : 'runBackendCase'
      const runnerCount = [
        ...source.matchAll(new RegExp(`\\b${runnerName}(?:<[^;{}]+>)?\\s*\\(`, 'gu'))
      ].length
      if (runnerCount < itMatches.length) {
        failures.push(
          `${relativePath}: ${itMatches.length} 个 it 只找到 ${runnerCount} 个 ${runnerName}`
        )
      }
    }
  }

  if (domain !== 'unit') {
    const duplicates = actualCaseIds.filter(
      (caseId, index, values) => values.indexOf(caseId) !== index
    )
    for (const caseId of new Set(duplicates)) failures.push(`${domain}: 重复 caseId ${caseId}`)

    if (rule.plan)
      commands.push([rule.plan, await readFile(path.join(PLAN_ROOT, rule.plan), 'utf8')])
    const gaps = declared ? [...declared].filter((id) => !linked.has(id)) : []
    if (declared) checkNewGaps(domain, rule, gaps)
    if (showGaps && gaps.length) console.log(`[${domain}] 未关联本域用例：${gaps.join(' ')}`)
    const summary = declared ? ` / 验收项 ${declared.size}（未关联本域用例 ${gaps.length}）` : ''
    summaries.push(`${domain} ${files.length} files / ${actualCaseIds.length} cases${summary}`)
  } else {
    summaries.push(`${domain} ${String(files.length)} files`)
  }
}

// Match literal selectors only. The runner still resolves suites, groups and release gates.
const { scripts } = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'))
commands.push(['package.json', Object.values(scripts).join('\n')])
for (const file of ['test.md', 'deploy/release.md']) {
  commands.push([file, await readFile(path.join(ROOT, 'doc', file), 'utf8')])
}
for (const [file, source] of commands) {
  for (const [, id] of source.matchAll(/--case\s+([\w-]+)(?=[\s`]|$)/gu)) {
    if (!runnableCases.has(id)) failures.push(`${file}: --case ${id} 没有对应的测试定义`)
  }
}

if (failures.length > 0) {
  throw new Error(`测试架构校验失败：\n${failures.map((item) => `- ${item}`).join('\n')}`)
}

process.stdout.write(`[test-architecture] ${summaries.join(', ')}\n`)
