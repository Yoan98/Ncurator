import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const directory = path.resolve('src/main/services/documentEngines')
const roots = { word: 'Document', excel: 'Workbook', ppt: 'Presentation', pdf: 'PDF' }

export const documentInputs = {
  documentCli: path.join(directory, 'cli/index.ts'),
  ...Object.fromEntries(
    Object.keys(roots).map((name) => ['document-' + name, path.join(directory, name, 'index.ts')])
  )
}

const exported = (node) => node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)
const tag = (node, name) => ts.getJSDocTags(node).find((t) => t.tagName.text === name)
const printer = ts.createPrinter({ removeComments: true })
const inline = (node) =>
  printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).replace(/\s+/g, ' ').trim()

// Read only the declared public surface. Do not include constructor plumbing,
// inferred third-party types or unreviewed implementation comments.
export function documentApi(file, root) {
  const source = ts.createSourceFile(
    file,
    fs.readFileSync(file, 'utf8'),
    ts.ScriptTarget.Latest,
    true
  )
  const objects = {}
  const types = {}
  const fields = {}
  const returns = new Map()
  const bases = {}
  for (const node of source.statements) {
    if (!exported(node) || tag(node, 'internal')) continue
    if (ts.isTypeAliasDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      types[node.name.text] = inline(node).replace(/^export /, '')
      const keys = new Set()
      const collect = (part) => {
        if (ts.isPropertySignature(part)) keys.add(inline(part.name))
        ts.forEachChild(part, collect)
      }
      collect(node)
      if (keys.size) fields[node.name.text] = [...keys]
      continue
    }
    if (!ts.isClassDeclaration(node)) continue
    const members = {}
    const parent = node.heritageClauses?.find(
      (clause) => clause.token === ts.SyntaxKind.ExtendsKeyword
    )?.types[0]
    if (parent) bases[node.name.text] = inline(parent.expression)
    objects[node.name.text] = members
    for (const m of node.members) {
      if (
        !m.name ||
        ts.isPrivateIdentifier(m.name) ||
        tag(m, 'internal') ||
        m.modifiers?.some(
          (t) =>
            t.kind === ts.SyntaxKind.PrivateKeyword || t.kind === ts.SyntaxKind.ProtectedKeyword
        )
      )
        continue
      const name = inline(m.name)
      const isStatic = m.modifiers?.some((t) => t.kind === ts.SyntaxKind.StaticKeyword)
      const prefix = isStatic ? 'static ' : ''
      const params = (m.parameters ?? []).map(inline).join(', ')
      if (!ts.isSetAccessorDeclaration(m) && !m.type)
        throw Error(file + ': Missing public return type on ' + name)
      const type = m.type ? inline(m.type) : ''
      if (
        type &&
        !isStatic &&
        (name !== 'get' || node.name.text !== root) &&
        !ts.isComputedPropertyName(m.name)
      ) {
        const access = node.name.text + '.' + name
        const read = (part) => {
          if (ts.isTypeReferenceNode(part)) {
            const target = inline(part.typeName)
            if (!returns.has(target)) returns.set(target, new Set())
            returns.get(target).add(access)
          }
          ts.forEachChild(part, read)
        }
        read(m.type)
      }
      const signature = ts.isGetAccessorDeclaration(m)
        ? 'get ' + name + '(): ' + type
        : ts.isSetAccessorDeclaration(m)
          ? 'set ' + name + '(' + params + ')'
          : ts.isPropertyDeclaration(m) || ts.isPropertySignature(m)
            ? inline(m)
            : prefix + name + '(' + params + '): ' + type
      const entry = (members[name] ??= { signatures: [] })
      entry.signatures.push(signature)
      const description = tag(m, 'api')?.comment
      if (typeof description === 'string') entry.description = description
    }
    const targets = tag(node, 'apiFor')?.comment
    if (typeof targets === 'string') {
      const note = tag(node, 'api')?.comment
      if (typeof note !== 'string') throw Error(file + ': Missing shared API note')
      for (const name of targets.trim().split(/\s+/)) {
        if (!Object.hasOwn(members, name)) throw Error(file + ': Missing API member ' + name)
        members[name].note = note
      }
    }
  }
  if (!Object.hasOwn(objects, root)) throw Error('Missing SDK root ' + root)
  for (const [name, base] of Object.entries(bases)) {
    if (!Object.hasOwn(objects, base)) throw Error('Unknown public base class ' + base)
    objects[name] = { ...objects[base], ...objects[name] }
  }
  const access = Object.fromEntries(
    Object.keys(objects)
      .filter((name) => returns.has(name))
      .map((name) => [name, [...returns.get(name)]])
  )
  return { root, objects, types, fields, access, bases }
}

export const documentApiAssets = () => ({
  name: 'document-api',
  generateBundle() {
    for (const [name, root] of Object.entries(roots)) {
      const file = documentInputs['document-' + name]
      this.addWatchFile(file)
      this.emitFile({
        type: 'asset',
        fileName: 'document-' + name + '.json',
        source: JSON.stringify(documentApi(file, root))
      })
    }
  }
})
