import { readTestCaseIds, resolveString, stringConstants } from './case-ids.mjs'
import { readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

const ROOT = process.cwd()
const CASE_ROOT = path.join(ROOT, 'tests', 'case')
const PLAN_ROOT = path.join(ROOT, 'doc', 'test-plan')
const PRD_ROOT = path.join(ROOT, 'doc', 'prd')
const DOMAIN_RULES = {
  account: { type: 'e2e', plan: 'account-test.md', prd: 'account.md', acPrefixes: ['ACC'] },
  ai: { type: 'backend', plan: 'ai-test.md' },
  knowledge: { type: 'backend', plan: 'knowledge-test.md' },
  settings: { type: 'e2e', plan: 'settings-test.md', prd: 'settings.md', acPrefixes: ['SET'] },
  workbench: {
    type: 'e2e',
    plan: 'workbench-test.md',
    prd: 'workbench.md',
    acPrefixes: ['WB', 'ST']
  },
  unit: { type: 'backend', plan: '' }
}
const PLAN_FIELDS = ['测试类型', 'What', 'Why', 'How', 'Oracle']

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

const fixturePathConstants = (source) =>
  new Set(
    [...source.matchAll(/\bconst\s+([A-Za-z_$][\w$]*)\s*=[^;]*tests\/fixtures[^;]*;/gu)].map(
      (match) => match[1]
    )
  )

const planCases = async (planName) => {
  const source = await readFile(path.join(PLAN_ROOT, planName), 'utf8')
  const headings = [...source.matchAll(/^#{4,5} `([^`]+)`\s*$/gmu)]
  return {
    source,
    cases: headings.map((heading, index) => ({
      id: heading[1],
      body: source
        .slice(heading.index, headings[index + 1]?.index ?? source.length)
        .split(/\n#{1,3} /u)[0]
    }))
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

  for (const filePath of files) {
    const source = await readFile(filePath, 'utf8')
    const relativePath = path.relative(ROOT, filePath)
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
    const fixtureConstants = fixturePathConstants(source)
    const writeTargetArgIndex = {
      writeFile: 0,
      appendFile: 0,
      writeFileSync: 0,
      appendFileSync: 0,
      mkdir: 0,
      mkdirSync: 0,
      rm: 0,
      rmSync: 0,
      unlink: 0,
      unlinkSync: 0,
      copyFile: 1,
      copyFileSync: 1,
      cp: 1,
      rename: 1,
      renameSync: 1
    }
    const writeOpPattern = new RegExp(
      `\\b(${Object.keys(writeTargetArgIndex).join('|')})\\s*\\(`,
      'gu'
    )
    const extractArgs = (sourceText, argsStart) => {
      const args = []
      let depth = 1
      let current = ''
      let inString = null
      for (let index = argsStart; index < sourceText.length && depth > 0; index += 1) {
        const char = sourceText[index]
        if (inString) {
          current += char
          if (char === inString && sourceText[index - 1] !== '\\') inString = null
        } else if (char === '"' || char === "'" || char === '`') {
          inString = char
          current += char
        } else if (char === '(') {
          depth += 1
          current += char
        } else if (char === ')') {
          depth -= 1
          if (depth === 0) {
            args.push(current)
            break
          }
          current += char
        } else if (char === ',' && depth === 1) {
          args.push(current)
          current = ''
        } else {
          current += char
        }
      }
      return args
    }
    for (const match of source.matchAll(writeOpPattern)) {
      const targetIndex = writeTargetArgIndex[match[1]]
      const targetArg = extractArgs(source, match.index + match[0].length)[targetIndex] ?? ''
      const targetsFixture =
        targetArg.includes('tests/fixtures') ||
        /path\.(?:resolve|join)\(\s*['"`](?:[^'"`,)]*,\s*)?fixtures['"`]/u.test(targetArg) ||
        [...fixtureConstants].some((name) => new RegExp(`\\b${name}\\b`, 'u').test(targetArg))
      if (targetsFixture && !/\bgetFixtureWorkspacePath\b/u.test(targetArg)) {
        failures.push(
          `${relativePath}: 禁止向 tests/fixtures/** 写入或修改（fixture 只读，需要写入时复制到隔离 workspace）：${targetArg.slice(0, 100)}`
        )
      }
    }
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

  if (rule.plan) {
    const duplicates = actualCaseIds.filter(
      (caseId, index, values) => values.indexOf(caseId) !== index
    )
    for (const caseId of new Set(duplicates)) failures.push(`${domain}: 重复 caseId ${caseId}`)

    const plan = await planCases(rule.plan)
    commands.push([rule.plan, plan.source])
    const plannedCaseIds = plan.cases.map((item) => item.id)
    const planned = new Set(plannedCaseIds)
    const actual = new Set(actualCaseIds)
    for (const id of planned) {
      if (plannedCaseIds.indexOf(id) !== plannedCaseIds.lastIndexOf(id)) {
        failures.push(`${rule.plan}: 重复计划 caseId ${id}`)
      }
    }
    const oracleLines = []
    for (const item of plan.cases) {
      for (const field of PLAN_FIELDS) {
        if (!new RegExp(`^- ${field}：`, 'mu').test(item.body)) {
          failures.push(`${rule.plan}: case ${item.id} 缺少 ${field}`)
        }
      }
      const oracle = item.body.match(/^- Oracle：.*$/gmu)?.join('\n') || ''
      if (actual.has(item.id)) oracleLines.push(oracle)
      if (domain === 'account' && acceptanceReferences(oracle, rule.acPrefixes).size === 0) {
        failures.push(`${rule.plan}: case ${item.id} 的 Oracle 未登记验收编号`)
      }
    }
    const pending = new Set(
      [...plan.source.matchAll(/^待实现用例：([^\n]+)/gmu)].flatMap((match) =>
        [...match[1].matchAll(/`([^`]+)`/gu)].map((item) => item[1])
      )
    )
    for (const caseId of pending) {
      if (!planned.has(caseId) || actual.has(caseId))
        failures.push(`${rule.plan}: 待实现声明与用例状态不符 ${caseId}`)
    }
    for (const caseId of planned) {
      if (!actual.has(caseId) && !pending.has(caseId))
        failures.push(`${rule.plan}: case ${caseId} 没有实际测试`)
    }
    for (const caseId of actual) {
      if (!planned.has(caseId)) failures.push(`${domain}: case ${caseId} 未登记到 ${rule.plan}`)
    }

    let acceptanceSummary = ''
    if (rule.prd) {
      const prd = await readFile(path.join(PRD_ROOT, rule.prd), 'utf8')
      const prdAcs = validateAcceptanceDeclarations(rule, prd, failures)
      const planAcs = acceptanceReferences(plan.source, rule.acPrefixes)
      const linked = acceptanceReferences(oracleLines.join('\n'), rule.acPrefixes)
      const gaps = [...prdAcs].filter((ac) => !linked.has(ac))
      acceptanceSummary = ` / 验收项 ${prdAcs.size}（未关联本域用例 ${gaps.length}）`
      if (showGaps && gaps.length) {
        process.stdout.write(`[${domain}] 未关联本域用例：${gaps.join(' ')}\n`)
      }
      for (const ac of planAcs) {
        if (!prdAcs.has(ac)) failures.push(`${rule.plan}: 引用了不存在的 ${ac}`)
      }
    }
    summaries.push(
      `${domain} ${files.length} files / ${actual.size} cases${
        pending.size ? ` / ${pending.size} pending` : ''
      }${acceptanceSummary}`
    )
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
