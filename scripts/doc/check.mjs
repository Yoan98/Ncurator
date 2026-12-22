import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { dirname, join, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fromMarkdown } from 'mdast-util-from-markdown'

const root = fileURLToPath(new URL('../../', import.meta.url))
const { scripts } = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'))
const documents = [
  '.github/pull_request_template.md',
  'assets/brand/README.md',
  'build/vc-redist/win-x64/NOTICE.md',
  ...readdirSync(root).filter((name) => name.endsWith('.md')),
  ...readdirSync(join(root, 'doc'), { recursive: true })
    .filter((name) => name.endsWith('.md') && name !== 'ai-tool-prompt-audit.md')
    .map((name) => 'doc/' + name.replaceAll('\\', '/'))
]
const headings = new Map()
const links = []
const errors = []
let commandCount = 0

const textOf = (node) => node.value ?? node.alt ?? node.children?.map(textOf).join('') ?? ''

// 项目标题采用 GitHub 风格的锚点，重复标题按出现顺序加数字后缀。
function addHeading(ids, node) {
  const base = textOf(node)
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}_ -]/gu, '')
    .replaceAll(' ', '-')
  let id = base
  for (let n = 1; ids.has(id); n++) id = `${base}-${n}`
  ids.add(id)
}

function scan(file, node) {
  const location = `${file}:${node.position.start.line}`
  if (node.type === 'heading') addHeading(headings.get(file), node)
  if (node.url) links.push({ file, location, url: node.url })
  if (node.type === 'html') {
    for (const [, url] of node.value.matchAll(/\b(?:href|src)=["']([^"']+)["']/gi)) {
      links.push({ file, location, url })
    }
  }
  // Concrete repository files in code spans have no Markdown link to follow.
  if (
    node.type === 'inlineCode' &&
    /^(?:src|scripts|tests\/(?:case|harness)|doc)\/[\w./-]+\.(?:[cm]?[jt]sx?|md|json)$/u.test(
      node.value
    )
  ) {
    links.push({ file, location, url: relative(join(root, dirname(file)), join(root, node.value)) })
  }
  if (node.type === 'inlineCode' || node.type === 'code') {
    for (const [, command] of node.value.matchAll(/(?:^|&&|\|\|)\s*pnpm (?:run )?([\w:.-]+)/gm)) {
      if (command.startsWith('-') || ['install', 'exec', 'dlx', 'add', 'remove'].includes(command))
        continue
      commandCount++
      if (!Object.hasOwn(scripts, command)) errors.push(`${location} 未定义脚本 pnpm ${command}`)
    }
  }
  for (const child of node.children ?? []) scan(file, child)
}

for (const file of documents) {
  headings.set(file, new Set())
  const tree = fromMarkdown(readFileSync(join(root, file), 'utf8'))
  if (file.startsWith('doc/')) {
    const titles = tree.children.filter((node) => node.type === 'heading' && node.depth === 1)
    if (titles.length !== 1) errors.push(file + ' 应有一个一级标题')
  }
  scan(file, tree)
}

const indexed = new Set(
  links.filter(({ file }) => file === 'AGENTS.md').map(({ url }) => url.split('#')[0])
)
for (const file of documents) {
  if (file.startsWith('doc/') && !indexed.has(file))
    errors.push(file + ' 未列入 AGENTS.md 的文档索引')
}

let localCount = 0
for (const { file, location, url } of links) {
  if (/^(?:[a-z][\w+.-]*:|\/\/)/i.test(url)) continue
  localCount++
  const [path, fragment] = url.split('#')
  const target = path
    ? relative(
        root,
        resolve(root, dirname(file), decodeURIComponent(path.split('?')[0]))
      ).replaceAll('\\', '/')
    : file
  if (!existsSync(join(root, target))) errors.push(`${location} 路径不存在 ${url}`)
  else if (
    fragment &&
    headings.has(target) &&
    !headings.get(target).has(decodeURIComponent(fragment))
  ) {
    errors.push(`${location} 找不到标题 ${url}`)
  }
}

if (errors.length) {
  console.error(errors.join('\n'))
  process.exitCode = 1
} else {
  console.log(
    `[docs] ${documents.length} documents, ${localCount} local links, ${commandCount} script references`
  )
}
