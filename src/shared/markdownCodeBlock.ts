/**
 * Markdown 代码块展示规则（渲染层与单测共用的纯逻辑）。
 *
 * 围栏写法 ```lang 或 ~~~lang：语言标记决定 token 着色，同时也是代码块头部行
 * 展示给读者的语言名。没有标记的围栏显示为本地化的「纯文本」。
 */

const PLAIN_LANGUAGE_TAGS = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'plain-text'])

/** 读者看得懂的语言名：键统一小写；未收录的自定义语言按原样显示。 */
const LANGUAGE_DISPLAY_NAMES: Record<string, string> = {
  js: 'JavaScript',
  javascript: 'JavaScript',
  mjs: 'JavaScript',
  cjs: 'JavaScript',
  jsx: 'JSX',
  ts: 'TypeScript',
  typescript: 'TypeScript',
  mts: 'TypeScript',
  cts: 'TypeScript',
  tsx: 'TSX',
  vue: 'Vue',
  svelte: 'Svelte',
  html: 'HTML',
  htm: 'HTML',
  xml: 'XML',
  svg: 'SVG',
  css: 'CSS',
  scss: 'SCSS',
  sass: 'Sass',
  less: 'Less',
  json: 'JSON',
  jsonc: 'JSONC',
  json5: 'JSON5',
  yml: 'YAML',
  yaml: 'YAML',
  toml: 'TOML',
  ini: 'INI',
  properties: 'Properties',
  sql: 'SQL',
  plsql: 'PL/SQL',
  graphql: 'GraphQL',
  gql: 'GraphQL',
  md: 'Markdown',
  markdown: 'Markdown',
  mdx: 'MDX',
  tex: 'LaTeX',
  latex: 'LaTeX',
  bash: 'Bash',
  sh: 'Shell',
  shell: 'Shell',
  zsh: 'Zsh',
  fish: 'Fish',
  powershell: 'PowerShell',
  pwsh: 'PowerShell',
  'shell-session': 'Shell',
  bat: 'Batch',
  batch: 'Batch',
  cmd: 'Batch',
  py: 'Python',
  python: 'Python',
  rb: 'Ruby',
  ruby: 'Ruby',
  php: 'PHP',
  go: 'Go',
  golang: 'Go',
  rs: 'Rust',
  rust: 'Rust',
  java: 'Java',
  kotlin: 'Kotlin',
  kt: 'Kotlin',
  kts: 'Kotlin',
  swift: 'Swift',
  dart: 'Dart',
  lua: 'Lua',
  scala: 'Scala',
  r: 'R',
  c: 'C',
  cc: 'C++',
  cpp: 'C++',
  cxx: 'C++',
  'c++': 'C++',
  csharp: 'C#',
  cs: 'C#',
  'c#': 'C#',
  fsharp: 'F#',
  fs: 'F#',
  objectivec: 'Objective-C',
  objc: 'Objective-C',
  objcpp: 'Objective-C++',
  vb: 'VB.NET',
  vbnet: 'VB.NET',
  dockerfile: 'Dockerfile',
  docker: 'Dockerfile',
  makefile: 'Makefile',
  make: 'Makefile',
  cmake: 'CMake',
  diff: 'Diff',
  patch: 'Diff',
  mermaid: 'Mermaid',
  solidity: 'Solidity',
  proto: 'Protobuf',
  protobuf: 'Protobuf',
  nginx: 'Nginx',
  vim: 'Vim',
  wasm: 'WebAssembly',
  zig: 'Zig',
  nim: 'Nim',
  elixir: 'Elixir',
  erlang: 'Erlang',
  haskell: 'Haskell',
  clojure: 'Clojure',
  ocaml: 'OCaml',
  julia: 'Julia',
  perl: 'Perl',
  groovy: 'Groovy',
  gradle: 'Gradle',
  terraform: 'Terraform',
  hcl: 'HCL',
  csv: 'CSV'
}

/**
 * 高亮器（Prism / refractor）接受的别名：
 * 键是围栏里的短写，值是除原名之外还值得尝试的官方语言 id。
 */
const HIGHLIGHTER_ALIASES: Record<string, string[]> = {
  rs: ['rust'],
  pwsh: ['powershell'],
  'c++': ['cpp'],
  'c#': ['csharp'],
  cs: ['csharp'],
  mjs: ['javascript'],
  cjs: ['javascript'],
  mts: ['typescript'],
  cts: ['typescript'],
  jsonc: ['json', 'json5'],
  zsh: ['bash'],
  fish: ['bash'],
  terraform: ['hcl'],
  golang: ['go'],
  kt: ['kotlin'],
  kts: ['kotlin'],
  fs: ['fsharp'],
  objc: ['objectivec'],
  bat: ['batch'],
  cmd: ['batch'],
  tex: ['latex']
}

/** 短写经显示名再映射回 refractor 认识的 id，提高命中率（如 py→Python→python）。 */
const DISPLAY_NAME_IDS: Record<string, string[]> = {
  JavaScript: ['javascript'],
  TypeScript: ['typescript'],
  JSX: ['jsx'],
  TSX: ['tsx'],
  Python: ['python'],
  Bash: ['bash'],
  Shell: ['bash', 'shell-session'],
  Zsh: ['bash'],
  Fish: ['bash'],
  PowerShell: ['powershell'],
  Batch: ['batch'],
  Ruby: ['ruby'],
  Rust: ['rust'],
  Go: ['go'],
  Kotlin: ['kotlin'],
  'C++': ['cpp'],
  'C#': ['csharp'],
  'F#': ['fsharp'],
  'Objective-C': ['objectivec'],
  'VB.NET': ['vbnet'],
  Dockerfile: ['docker'],
  YAML: ['yaml'],
  TOML: ['toml'],
  INI: ['ini'],
  JSONC: ['json', 'json5'],
  JSON5: ['json5'],
  'PL/SQL': ['plsql'],
  GraphQL: ['graphql'],
  Markdown: ['markdown'],
  MDX: ['markdown'],
  LaTeX: ['latex'],
  HTML: ['markup', 'html'],
  XML: ['markup', 'xml'],
  SVG: ['markup', 'svg'],
  CSS: ['css'],
  SCSS: ['scss'],
  Less: ['less'],
  Diff: ['diff'],
  Mermaid: ['mermaid'],
  Solidity: ['solidity'],
  Protobuf: ['protobuf'],
  Nginx: ['nginx'],
  Vim: ['vim'],
  WebAssembly: ['wasm'],
  Zig: ['zig'],
  Nim: ['nim'],
  Elixir: ['elixir'],
  Erlang: ['erlang'],
  Haskell: ['haskell'],
  Clojure: ['clojure'],
  OCaml: ['ocaml'],
  Julia: ['julia'],
  Perl: ['perl'],
  Groovy: ['groovy'],
  Gradle: ['gradle'],
  Terraform: ['hcl'],
  HCL: ['hcl'],
  CSV: ['csv'],
  R: ['r'],
  C: ['c']
}

export type CodeLanguage =
  | { kind: 'plain'; displayName: null }
  | { kind: 'named'; displayName: string; highlightCandidates: string[] }

/**
 * 解析围栏信息串里的语言标记。
 * - 空标记或显式纯文本（text / txt / plaintext…）→ plain，由界面显示本地化的「纯文本」。
 * - 其他标记 → named：displayName 取可读别名，未收录则按原样；highlightCandidates
 *   是交给高亮器逐个尝试的语言 id，全部不被支持时退化为纯等宽着色但保留名字。
 */
export const resolveCodeLanguage = (tag: string | null | undefined): CodeLanguage => {
  const raw = normalizeCodeLanguageLabel(String(tag ?? ''))
  const key = raw.toLowerCase()
  if (PLAIN_LANGUAGE_TAGS.has(key)) return { kind: 'plain', displayName: null }
  const displayName = LANGUAGE_DISPLAY_NAMES[key] || raw
  const candidates = [
    key,
    ...(HIGHLIGHTER_ALIASES[key] || []),
    ...(DISPLAY_NAME_IDS[displayName] || [])
  ].filter((id, index, list) => id.length > 0 && list.indexOf(id) === index)
  return { kind: 'named', displayName, highlightCandidates: candidates }
}

/** 从候选中就地取第一个高亮器认识（不会 throw）的 id；都不认识返回 null。 */
export const pickHighlightLanguage = (
  candidates: readonly string[],
  isSupported: (id: string) => boolean
): string | null => candidates.find((id) => isSupported(id)) || null

/** 头部行语言名：压缩连续空白，去掉控制字符，避免标签被撑破或换行。 */
export const normalizeCodeLanguageLabel = (label: string): string =>
  label
    .replace(/\p{Cc}+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()

export type FenceState = 'closed' | 'open' | 'none'

/** 切片首行可能带引用前缀（`> `），先剥掉再识别围栏。 */
const stripQuotePrefix = (line: string): string => line.replace(/^\s*(?:>\s*)+/, '')
const FENCE_OPENER = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSER = /^\s*(`{3,}|~{3,})\s*$/

/**
 * 判断代码块的围栏状态。
 *
 * `slice` 是代码节点在原始 Markdown 中的切片（remark position 的 start..end）。
 * remark 的代码节点 value 永远以换行结尾，无法区分围栏闭合与否；但切片保留了
 * 原始围栏行：
 * - `closed`：首行是围栏开头，末行是与开头同字符、长度不短于开头的纯围栏标记；
 * - `open`：首行是围栏开头，但末行是信息串或半截代码（流式输出中常见）；
 * - `none`：不是围栏代码块（缩进代码块等），首行不是围栏开头。
 */
export const fenceStateOf = (slice: string): FenceState => {
  const lines = slice.replace(/\r\n?/g, '\n').split('\n')
  const opener = FENCE_OPENER.exec(stripQuotePrefix(lines[0] ?? ''))
  if (!opener) return 'none'
  const marker = opener[1]
  // 围栏收尾行之后的那一个换行属于切片但不属于内容，先拿掉再找末行。
  let last = lines.length - 1
  while (last > 0 && lines[last].trim() === '') last -= 1
  const closer = FENCE_CLOSER.exec(stripQuotePrefix(lines[last]))
  if (!closer) return 'open'
  return closer[1][0] === marker[0] && closer[1].length >= marker.length ? 'closed' : 'open'
}