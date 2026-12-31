import { checkUnits } from './check-units.mjs'
import { readTestCaseIds, resolveString, stringConstants } from './case-ids.mjs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'

const ROOT = process.cwd()
const CASE_ROOT = path.join(ROOT, 'tests', 'case')
const EVALS_ROOT = path.join(ROOT, 'doc', 'evals')
const PRD_ROOT = path.join(ROOT, 'doc', 'prd')
const DOMAIN_RULES = {
  account: { type: 'e2e', prd: 'account.md', prefixes: ['ACC'] },
  ai: { type: 'evals', plan: 'ai.md' },
  knowledge: { type: 'evals', plan: 'knowledge.md' },
  settings: { type: 'e2e', prd: 'settings.md', prefixes: ['SET'] },
  workbench: {
    type: 'e2e',
    prd: 'workbench.md',
    prefixes: ['WB', 'ST']
  },
  unit: { type: 'unit' }
}

// Evals suite directory and its evaluation id prefix. Directory decides the domain,
// so an evaluation id cannot cross into another suite or domain.
const EVALUATION_SUITES = {
  ai: {
    harness: 'EV-AI-HARNESS-',
    tool: 'EV-AI-TOOL-',
    engine: 'EV-AI-ENGINE-'
  },
  knowledge: {
    foundation: 'EV-KB-'
  }
}

const EVALUATION_ID = /^EV-(?:AI-(?:HARNESS|TOOL|ENGINE)|KB)-\d{3}$/u


// Unit must not reach Renderer code directly or through harness helpers.
function importsRenderer(filePath) {
  const visited = new Set()
  const relativeRenderer = (specifier, fromFile) => {
    const target = path.resolve(path.dirname(fromFile), specifier)
    const candidates = [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`]
    return candidates.some((candidate) =>
      candidate.split(path.sep).includes('renderer') &&
      path.relative(ROOT, candidate).startsWith(path.join('src', 'renderer'))
    )
  }
  const inspect = (filePath) => {
    if (visited.has(filePath)) return false
    visited.add(filePath)
    if (path.relative(ROOT, filePath).split(path.sep).join('/').includes('src/renderer')) return true
    let source
    try {
      source = ts.sys.readFile(filePath)
    } catch {
      return false
    }
    if (!source) return false
    if (/from\s+['"][^'"]*src\/renderer/u.test(source)) return true
    for (const match of source.matchAll(
      /(?:import|export)\s[^;]*?from\s+['"](\.[^'"]*)['"]/gu
    )) {
      const specifier = match[1]
      if (!specifier) continue
      if (relativeRenderer(specifier, filePath)) return true
      const base = path.resolve(path.dirname(filePath), specifier)
      for (const candidate of [
        base,
        `${base}.ts`,
        `${base}.tsx`,
        `${base}.mts`,
        path.join(base, 'index.ts')
      ]) {
        if (!/\.(?:ts|tsx|mts)$/u.test(candidate) && candidate !== base) continue
        if (ts.sys.fileExists(candidate) && /^(?:tests|src)[/\\]/u.test(path.relative(ROOT, candidate))) {
          if (inspect(candidate)) return true
          break
        }
      }
    }
    return false
  }
  return inspect(filePath)
}

function productRequirements(rule, markdown, failures) {
  const requirements = new Map()
  let current
  for (const line of markdown.split(/\r?\n/u)) {
    if (line.startsWith('#')) {
      current = line.match(/^#{3,4} ([A-Z][A-Z0-9-]+-\d{3})\s+\S/u)?.[1]
      if (!current) continue
      if (!rule.prefixes.includes(current.split('-')[0]))
        failures.push(rule.prd + ' 需求前缀错误 ' + current)
      if (requirements.has(current)) failures.push(rule.prd + ' 重复需求编号 ' + current)
      requirements.set(current, false)
    } else if (line.startsWith('- 验收：')) {
      if (!current) failures.push(rule.prd + ' 验收缺少所属需求 ' + line)
      else if (line.slice(5).trim()) requirements.set(current, true)
    } else if (current && /^ {2}- \S/.test(line) && requirements.get(current) === 'list') {
      requirements.set(current, true)
    }
    if (current && line.trimEnd() === '- 验收：') requirements.set(current, 'list')
    if (/-AC\d+\b/.test(line)) failures.push(rule.prd + ' 存在旧验收编号')
  }
  if (!requirements.size) failures.push(rule.prd + ' 没有需求')
  for (const [id, accepted] of requirements)
    if (accepted !== true) failures.push(id + ' 没有验收要求')
  return requirements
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
function readRequirements(tree, constants, failures, consentCases) {
  const { fileName: file } = tree
  const byCase = new Map()
  function visit(node) {
    if (ts.isCallExpression(node)) {
      const call = node.expression.getText()
      if (
        /^(it|test|describe)\.(skip|todo|only)\b/u.test(call) ||
        /^(it|test|describe)\.(skipIf\(true\)|runIf\(false\))/u.test(call) ||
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
      // Fixture setup can supply defaults only before both ownership fields.
      const overridden = ['caseId', 'requirement'].some((key) => {
        const index = properties.findIndex((p) => p.name?.getText() === key)
        return (
          index < 0 ||
          properties
            .slice(index + 1)
            .some(
              (p) =>
                ts.isSpreadAssignment(p) ||
                p.name?.getText() === key ||
                (p.name && ts.isComputedPropertyName(p.name))
            )
        )
      })
      const entry = field('requirement')
      if (
        !id ||
        !entry ||
        !ts.isStringLiteral(entry) ||
        field('acceptance') ||
        overridden
      ) {
        failures.push(file + ' 每个场景必须显式声明唯一的需求编号')
      } else {
        const owner = entry.text
        if (byCase.has(id) && byCase.get(id) !== owner)
          failures.push(file + ' 同一场景不同分支不能归属不同需求 ' + id)
        byCase.set(id, owner)
      }
      const consent = field('requiresConsent')
      if (consent) {
        if (consent.kind === ts.SyntaxKind.TrueKeyword) consentCases.add(id)
        else if (consent.kind !== ts.SyntaxKind.FalseKeyword)
          failures.push(file + ' requiresConsent 必须是布尔字面量')
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return byCase
}

// Evals declare one primary evaluation id per case object. Directory decides the
// domain and suite, so an id cannot cross into another suite or domain.
function readEvaluations(tree, source, failures, file) {
  const literals = new Map(
    [...source.matchAll(/\bconst\s+([A-Za-z_][A-Za-z0-9_]*)\s*=\s*['"]([^'"]+)['"]/gu)].map(
      (match) => [match[1], match[2]]
    )
  )
  const values = []
  const byCase = new Map()
  function stringValue(node) {
    if (!node) return null
    if (ts.isStringLiteral(node)) return node.text
    if (ts.isIdentifier(node)) return literals.get(node.text) ?? null
    return null
  }
  function visit(node) {
    if (ts.isObjectLiteralExpression(node)) {
      const properties = node.properties
      const valueOf = (key) => {
        for (const p of properties) {
          if (ts.isPropertyAssignment(p) && p.name?.getText() === key)
            return stringValue(p.initializer)
          if (ts.isShorthandPropertyAssignment(p) && p.name.getText() === key)
            return literals.get(key) ?? null
        }
        return null
      }
      const caseId = valueOf('caseId')
      const evaluation = valueOf('evaluation')
      if (caseId && !evaluation) {
        if (node.properties.some((p) => p.name?.getText() === 'caseId'))
          values.push({ caseId, evaluation: null })
        else byCase.set(caseId, null)
      }
      if (evaluation) {
        if (caseId) byCase.set(caseId, evaluation)
        if (!byCase.has('__file__')) byCase.set('__file__', evaluation)
        const flag = properties.find((p) => p.name?.getText() === 'requiresConsent')
        if (flag && (!ts.isPropertyAssignment(flag) ||
            ![ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword].includes(flag.initializer.kind)))
          failures.push(file + ' requiresConsent 必须是布尔字面量')
        if (caseId && flag?.initializer?.kind === ts.SyntaxKind.TrueKeyword) consentCases.add(caseId)
        values.push({ caseId, evaluation })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return { byCase, values }
}

const failures = process.argv.includes('--audit') ? checkUnits() : []
const consentCases = new Set()
const summaries = []
const runnableCases = new Set()
const productCases = new Set()
for (const entry of await readdir(CASE_ROOT)) {
  if (!['e2e', 'unit', 'evals'].includes(entry)) failures.push('非法测试目录 ' + entry)
}
for (const type of ['e2e', 'evals']) {
  for (const name of await readdir(path.join(CASE_ROOT, type))) {
    if (DOMAIN_RULES[name]?.type !== type) failures.push('未知测试领域 ' + type + '/' + name)
  }
}
const commands = []
const showGaps = process.argv.includes('--gaps')

for (const [domain, rule] of Object.entries(DOMAIN_RULES)) {
  const domainRoot =
    domain === 'unit' ? path.join(CASE_ROOT, 'unit') : path.join(CASE_ROOT, rule.type, domain)
  const files = await walk(domainRoot, domain === 'account')
  const actualCaseIds = []
  const declared = rule.prd
    ? productRequirements(rule, await readFile(path.join(PRD_ROOT, rule.prd), 'utf8'), failures)
    : null
  const linked = new Set()
  const evaluationLinks = []
  const evaluationOwners = new Map()
  const registeredEvaluations = new Set()
  if (rule.type === 'evals') {
    const planSource = await readFile(path.join(EVALS_ROOT, rule.plan), 'utf8')
    for (const [, id] of planSource.matchAll(/^### (EV-[A-Z]+(?:-[A-Z]+)*-\d{3})\b/gmu))
      registeredEvaluations.add(id)
    commands.push([rule.plan, planSource])
  }

  for (const filePath of files) {
    const source = await readFile(filePath, 'utf8')
    const relativePath = path.relative(ROOT, filePath)
    const tree = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true)
    const relativeParts = path.relative(domainRoot, filePath).split(path.sep)
    const expectedSuite = relativeParts.length > 1 ? relativeParts[0] : null
    if (rule.type === 'evals') {
      const allowed = EVALUATION_SUITES[domain]
      if (!expectedSuite || !(expectedSuite in allowed)) {
        failures.push(`${relativePath}: Evals 用例必须放在 ${Object.keys(allowed).join('/')} 子目录`)
      }
    }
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
    if (rule.type !== 'e2e' && isE2E) failures.push(`${relativePath}: ${domain} 不允许产品 E2E`)
    if (rule.type === 'evals' && !isE2E && !/\brunBackendCase\b/u.test(source))
      failures.push(`${relativePath}: Evals 用例必须通过 runBackendCase 执行`)
    if (rule.type === 'evals' && isE2E)
      failures.push(`${relativePath}: Evals 不允许产品 E2E，真实模型任务用 runBackendCase`)
    if (rule.type === 'evals') {
      const { values } = readEvaluations(tree, source, failures, relativePath)
      const expectedPrefix = EVALUATION_SUITES[domain][expectedSuite] || ''
      const fileEvaluations = new Set(values.map((item) => item.evaluation).filter(Boolean))
      if (fileEvaluations.size === 0) failures.push(`${relativePath}: 缺少主评估编号 evaluation`)
      for (const item of values) {
        if (!item.evaluation) {
          if (item.caseId)
            failures.push(`${relativePath}: 场景 ${item.caseId} 缺少主评估编号 evaluation`)
          continue
        }
        if (!EVALUATION_ID.test(item.evaluation))
          failures.push(`${relativePath}: 评估编号格式错误 ${item.evaluation}`)
        else if (expectedPrefix && !item.evaluation.startsWith(expectedPrefix))
          failures.push(
            `${relativePath}: 评估编号 ${item.evaluation} 与目录 ${expectedSuite} 不一致`
          )
        if (!registeredEvaluations.has(item.evaluation))
          failures.push(`${relativePath}: 评估编号 ${item.evaluation} 未在 doc/evals/${rule.plan} 登记`)
        if (item.caseId) {
          const key = item.caseId
          if (evaluationOwners.has(key)) failures.push(`${domain}: 重复 caseId ${key}`)
          evaluationOwners.set(key, item.evaluation)
          evaluationLinks.push({ caseId: key, evaluation: item.evaluation, file: relativePath })
        }
      }
    }
    for (const match of source.matchAll(/\bknowledge\s*:\s*['"]([^'"]+)['"]/gu)) {
      if (!['none', 'cached', 'cold'].includes(match[1]))
        failures.push(`${relativePath}: unsupported knowledge policy ${match[1]}`)
    }
    if (declared && isE2E) {
      const owners = readRequirements(tree, constants, failures, consentCases)
      for (const id of caseIds) {
        if (productCases.has(id)) failures.push('跨文件重复场景 ' + id)
        productCases.add(id)
        const owner = owners.get(id)
        if (!declared.has(owner))
          failures.push(relativePath + ' ' + id + ' 未绑定本域有效需求 ' + owner)
        else {
          linked.add(owner)
          if (process.argv.includes('--links')) {
            console.log(id, owner + (consentCases.has(id) ? ' consent' : ''))
          }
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
      failures.push(`${relativePath}: 完整生产工具 runtime 流程不允许由 Unit 直接拥有`)
    }
    if (domain === 'unit' && /\brunBackendCase\b/u.test(source)) {
      failures.push(`${relativePath}: Unit 不允许运行完整后端用例，纯规则留 Unit，用户结果迁 E2E`)
    }
    if (domain === 'unit' && importsRenderer(filePath)) {
      failures.push(`${relativePath}: Unit 不允许引用 Renderer 代码（含经 harness 转出）`)
    }
    checkFixtureWrites(tree, failures)
    if ((domain === 'ai' || domain === 'knowledge') && /\bvi\.(?:fn|mock|spyOn)\b/u.test(source)) {
      failures.push(`${relativePath}: Evals 禁止 vi.fn / vi.mock / vi.spyOn，假对象只属于 unit`)
    }
    // Real model cases only accept a live env config and never scripted responses.
    const harnessModes = [...source.matchAll(/\bharnessMode\s*:\s*['"]([^'"]+)['"]/gu)].map(
      (match) => match[1]
    )
    if (harnessModes.includes('live')) {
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
      commands.push([rule.plan, await readFile(path.join(EVALS_ROOT, rule.plan), 'utf8')])
    if (rule.type === 'evals' && process.argv.includes('--links')) {
      for (const item of evaluationLinks) {
        console.log(item.caseId, item.evaluation + (consentCases.has(item.caseId) ? ' consent' : ''))
      }
    }
    const gaps = declared ? [...declared.keys()].filter((id) => !linked.has(id)) : []
    if (gaps.length) failures.push(rule.prd + ' 缺少产品 E2E ' + gaps.join(' '))
    if (showGaps && gaps.length) console.log(`[${domain}] 未关联本域用例：${gaps.join(' ')}`)
    const summary = declared ? ` / 需求 ${declared.size}（未关联本域用例 ${gaps.length}）` : ''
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
