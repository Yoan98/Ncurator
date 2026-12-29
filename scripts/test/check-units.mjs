// Unit ownership is inferred from the implementation under test, never a second registry.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, dirname, basename, sep } from 'node:path'
import ts from 'typescript'

const files = (directory) =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const name = join(directory, entry.name)
    return entry.isDirectory() ? files(name) : entry.isFile() ? [name] : []
  })

export function checkUnits() {
  const errors = []
  const hints = new Set()
  const modules = new Map()
  const bodies = new Map()
  const root = 'tests/case/unit'
  for (const file of files(root)) {
    const source = readFileSync(file, 'utf8')
    if (!/^[a-z0-9][a-z0-9-]*\.test\.ts$/i.test(basename(file))) {
      errors.push(file + ' 非法 Unit 文件名')
      continue
    }
    const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    const targets = new Set()
    let tests = 0
    function visit(node) {
      const specifier = ts.isImportDeclaration(node)
        ? node.moduleSpecifier
        : ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword
          ? node.arguments[0]
          : undefined
      if (specifier && ts.isStringLiteral(specifier)) {
        const path = specifier.text
        if (path.startsWith('.')) {
          const target = join(dirname(file), path)
          const resolved = ts.resolveModuleName(
            path,
            file,
            { moduleResolution: ts.ModuleResolutionKind.Bundler },
            ts.sys
          ).resolvedModule
          if (!resolved && !existsSync(target)) errors.push(file + ' 引用不存在的模块 ' + path)
          if (
            (!ts.isImportDeclaration(node) || !node.importClause?.isTypeOnly) &&
            !target.startsWith(join('tests', 'case') + sep)
          )
            targets.add(target)
        }
        if (path.startsWith('@/') || path.startsWith('@ncurator/')) targets.add(path)
      }
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(tree)
        if (
          /^(it|test|describe)\.(only|skip|todo)(\b|$)/.test(callee) ||
          /^(it|test|describe)\.(skipIf\(true\)|runIf\(false\))/.test(callee)
        ) {
          errors.push(file + ' 禁止固定跳过或仅运行指定用例')
        }
        if (/^(it|test)(\.|$)/.test(callee)) {
          const callback = node.arguments.find(
            (arg) => ts.isArrowFunction(arg) || ts.isFunctionExpression(arg)
          )
          if (callback) {
            tests++
            const body = callback.body
            if (ts.isBlock(body) && !body.statements.length) errors.push(file + ' 空测试')
            const text = body.getText(tree)
            if (bodies.has(text)) hints.add('重复测试体 ' + bodies.get(text) + ' / ' + file)
            else bodies.set(text, file)
          } else if (callee === 'it' || callee === 'test') {
            if (node.arguments.length < 2) errors.push(file + ' 缺少测试实现')
            else tests++
          }
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(tree)
    if (!tests) errors.push(file + ' 没有测试')
    // Engineering tests may execute a script directly, including from an embedded Python snippet.
    if (!targets.size) {
      for (const [, name] of source.matchAll(
        /['"]((?:scripts|resources|frontend)\/[\w./-]+\.(?:py|mjs|json)|vercel\.json)['"]/gu
      )) {
        if (existsSync(name)) targets.add(name)
      }
    }
    if (!targets.size) errors.push('Unit 缺少有效被测模块 ' + file)
    if (targets.size === 1) {
      const [target] = targets
      if (!modules.has(target)) modules.set(target, [])
      modules.get(target).push(file)
    }
  }
  for (const [target, entries] of modules) {
    if (entries.length > 1) hints.add('复核同模块分组 ' + target + ' ' + entries.join(', '))
  }
  // Dynamic and directory-based fixture loading is common. Only flag candidates for review.
  const sources = ['tests/case', 'tests/harness', 'scripts']
    .flatMap(files)
    .filter((name) => /\.(?:ts|mjs|mts|py)$/.test(name))
    .map((name) => readFileSync(name, 'utf8'))
    .join('\n')
  for (const entry of readdirSync('tests/fixtures')) {
    if (!sources.includes(entry)) hints.add('未找到夹具入口引用 ' + entry)
  }
  for (const file of files('tests/harness')) {
    if (!/\.ts$/.test(file)) continue
    if (!sources.includes('/' + basename(file, '.ts'))) hints.add('核对辅助代码入口 ' + file)
  }
  for (const message of hints) console.warn('[审查] ' + message)
  return errors
}
