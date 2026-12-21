/**
 * 生成 doc/ai-tool-prompt-audit.md（按需生成，不入库）
 * 运行：pnpm doc:ai-tool-prompt-audit
 */
import {
  buildBrainSystemPrompt,
  buildBrainUserMessageForInput
} from '../../src/main/services/ai/human/prompts/brain'
import { parseSkillMarkdown } from '../../src/main/services/skills/UserSkillService'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toJSONSchema } from 'zod/v4'
import type { z } from 'zod/v4'
import {
  RUNTIME_TOOLSET_CATALOG,
  listRuntimeToolNamesForToolset
} from '../../src/main/services/ai/human/toolsets'
import { getToolSpec } from '../../src/main/services/ai/human/tools/registry'
import {
  renderGenericModelError,
  renderModelResultWith
} from '../../src/main/services/ai/human/shared/modelToolResultRenderers'
import type { JsonObject, JsonValue } from '../../src/shared/types'
import type { HumanToolSpec } from '../../src/main/services/ai/human/tools/types'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
const OUT_PATH = path.join(ROOT, 'doc/ai-tool-prompt-audit.md')

type JsonSchemaNode = Record<string, unknown>
type FieldRow = { path: string; type: string; required: boolean; description: string }
type OutField = { path: string; description: string }
type OutputCase = {
  label: string
  ok: boolean
  input?: JsonObject
  args?: JsonObject
  data?: JsonValue
}
type ExampleCase = { label: string; ok: boolean; input: JsonObject; data?: JsonValue }

const isJsonObject = (value: unknown): value is JsonSchemaNode =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

const asNodeArray = (value: unknown): JsonSchemaNode[] =>
  Array.isArray(value) ? value.filter(isJsonObject) : []

const resolveRef = (node: JsonSchemaNode, root: JsonSchemaNode): JsonSchemaNode => {
  const ref = node.$ref
  if (typeof ref !== 'string' || !ref.startsWith('#/$defs/')) return node
  const name = ref.slice('#/$defs/'.length)
  const defs = isJsonObject(root.$defs) ? (root.$defs as Record<string, JsonSchemaNode>) : {}
  return defs[name] || node
}

const unwrapNode = (node: JsonSchemaNode, root: JsonSchemaNode): JsonSchemaNode => {
  let current = resolveRef(node, root)
  const anyOf = asNodeArray(current.anyOf)
  if (anyOf.length === 1) current = unwrapNode(anyOf[0]!, root)
  const oneOf = asNodeArray(current.oneOf)
  if (oneOf.length === 1) current = unwrapNode(oneOf[0]!, root)
  return current
}

const schemaTypeLabel = (node: JsonSchemaNode, root: JsonSchemaNode): string => {
  const display = node['x-display-type']
  if (typeof display === 'string') return display
  if (Object.prototype.hasOwnProperty.call(node, 'const')) return JSON.stringify(node.const)
  const enumValues = node.enum
  if (Array.isArray(enumValues) && enumValues.length > 0) {
    return enumValues.map((v) => JSON.stringify(v)).join(' | ')
  }
  const anyOf = asNodeArray(node.anyOf)
  if (anyOf.length > 0) {
    return anyOf.map((item) => schemaTypeLabel(unwrapNode(item, root), root)).join(' | ')
  }
  const oneOf = asNodeArray(node.oneOf)
  if (oneOf.length > 0) {
    return oneOf.map((item) => schemaTypeLabel(unwrapNode(item, root), root)).join(' | ')
  }
  if (node.type === 'array') {
    const items = node.items
    if (Array.isArray(items)) {
      return `[${items.map((i) => schemaTypeLabel(unwrapNode(i as JsonSchemaNode, root), root)).join(', ')}]`
    }
    if (isJsonObject(items)) return `${schemaTypeLabel(unwrapNode(items, root), root)}[]`
    return 'array'
  }
  if (node.type === 'object' || isJsonObject(node.properties)) return 'object'
  if (typeof node.type === 'string') return node.type === 'integer' ? 'number' : node.type
  if (Array.isArray(node.type)) return node.type.join(' | ')
  return 'unknown'
}

const collectFieldRows = (
  node: JsonSchemaNode,
  root: JsonSchemaNode,
  prefix: string,
  requiredSet: Set<string>,
  rows: FieldRow[]
): void => {
  const current = unwrapNode(node, root)
  const properties = isJsonObject(current.properties) ? current.properties : {}
  const required = new Set(
    Array.isArray(current.required) ? current.required.map(String) : [...requiredSet]
  )
  for (const [key, rawChild] of Object.entries(properties)) {
    if (!isJsonObject(rawChild)) continue
    const child = unwrapNode(rawChild, root)
    const fieldPath = prefix ? `${prefix}.${key}` : key
    const desc =
      typeof child.description === 'string'
        ? child.description.trim()
        : typeof rawChild.description === 'string'
          ? rawChild.description.trim()
          : ''
    const constraint =
      typeof child['x-constraint'] === 'string' ? String(child['x-constraint']).trim() : ''
    const fullDesc = [desc, constraint ? `(约束: ${constraint})` : ''].filter(Boolean).join(' ')
    const isRequired = required.has(key)
    const typeLabel = schemaTypeLabel(child, root)
    const oneOf = asNodeArray(child.oneOf)
    const anyOf = asNodeArray(child.anyOf)
    const isUnion = oneOf.length > 1 || anyOf.length > 1
    if (isUnion) {
      rows.push({
        path: fieldPath,
        type: typeLabel,
        required: isRequired,
        description: fullDesc || '联合类型'
      })
      const branches = oneOf.length > 1 ? oneOf : anyOf
      branches.forEach((branch, index) => {
        const branchNode = unwrapNode(branch, root)
        const branchLabel =
          typeof branchNode.title === 'string'
            ? branchNode.title
            : Object.prototype.hasOwnProperty.call(branchNode, 'const')
              ? String(branchNode.const)
              : `branch_${index + 1}`
        collectFieldRows(branchNode, root, `${fieldPath}[${branchLabel}]`, new Set(), rows)
      })
    } else if (child.type === 'object' || isJsonObject(child.properties)) {
      rows.push({ path: fieldPath, type: 'object', required: isRequired, description: fullDesc })
      collectFieldRows(child, root, fieldPath, new Set(), rows)
    } else {
      rows.push({ path: fieldPath, type: typeLabel, required: isRequired, description: fullDesc })
    }
  }
}

const extractFieldRows = (schema: z.ZodType): FieldRow[] => {
  const root = toJSONSchema(schema) as JsonSchemaNode
  const rows: FieldRow[] = []
  collectFieldRows(root, root, '', new Set(), rows)
  return rows
}

const collectRootUnionFieldRows = (schema: z.ZodType): FieldRow[] | null => {
  const root = toJSONSchema(schema) as JsonSchemaNode
  const top = unwrapNode(root, root)
  const branches =
    asNodeArray(top.oneOf).length > 0 ? asNodeArray(top.oneOf) : asNodeArray(top.anyOf)
  if (branches.length <= 1) return null
  const rows: FieldRow[] = []
  branches.forEach((branch, index) => {
    const branchNode = unwrapNode(branch, root)
    const label = Object.prototype.hasOwnProperty.call(branchNode, 'const')
      ? String(branchNode.const)
      : typeof branchNode.properties === 'object' &&
          isJsonObject(branchNode.properties) &&
          isJsonObject(branchNode.properties.type) &&
          Object.prototype.hasOwnProperty.call(branchNode.properties.type, 'const')
        ? String((branchNode.properties.type as JsonSchemaNode).const)
        : `branch_${index + 1}`
    collectFieldRows(branchNode, root, `[${label}]`, new Set(), rows)
  })
  return rows
}

const minimalFromSchema = (node: JsonSchemaNode, root: JsonSchemaNode): JsonValue => {
  const current = unwrapNode(node, root)
  if (Object.prototype.hasOwnProperty.call(current, 'const')) return current.const as JsonValue
  const enumValues = current.enum
  if (Array.isArray(enumValues) && enumValues.length > 0) return enumValues[0] as JsonValue
  const anyOf = asNodeArray(current.anyOf)
  if (anyOf.length > 0) return minimalFromSchema(anyOf[0]!, root)
  const oneOf = asNodeArray(current.oneOf)
  if (oneOf.length > 0) return minimalFromSchema(oneOf[0]!, root)
  if (current.type === 'object' || isJsonObject(current.properties)) {
    const properties = isJsonObject(current.properties) ? current.properties : {}
    const required = new Set(
      Array.isArray(current.required) ? current.required.map(String) : Object.keys(properties)
    )
    const output: JsonObject = {}
    for (const key of required) {
      const child = properties[key]
      if (isJsonObject(child)) output[key] = minimalFromSchema(child, root) as JsonValue
    }
    return output
  }
  if (current.type === 'array') {
    const minItems = typeof current.minItems === 'number' ? current.minItems : 1
    const items = current.items
    const itemNode = Array.isArray(items) ? items[0] : items
    if (!isJsonObject(itemNode)) return []
    return Array.from({ length: Math.max(1, minItems) }, () => minimalFromSchema(itemNode, root))
  }
  if (current.type === 'boolean') return true
  if (current.type === 'number' || current.type === 'integer') return 1
  if (current.type === 'null') return null
  return 'example'
}

const branchLabelFromInput = (input: JsonObject, index: number): string => {
  if (typeof input.type === 'string') return input.type
  if (typeof input.action === 'string') return input.action
  return `branch_${index + 1}`
}

const extractUnionExamples = (schema: z.ZodType): Array<{ label: string; input: JsonObject }> => {
  const root = toJSONSchema(schema) as JsonSchemaNode
  const top = unwrapNode(root, root)
  const branches =
    asNodeArray(top.oneOf).length > 0 ? asNodeArray(top.oneOf) : asNodeArray(top.anyOf)
  if (branches.length > 1) {
    return branches.map((branch, index) => {
      const input = minimalFromSchema(branch, root) as JsonObject
      return { label: branchLabelFromInput(input, index), input }
    })
  }
  if (top.type === 'object' || isJsonObject(top.properties)) {
    const properties = isJsonObject(top.properties) ? top.properties : {}
    for (const [key, rawChild] of Object.entries(properties)) {
      if (!isJsonObject(rawChild)) continue
      const child = unwrapNode(rawChild, root)
      const nested =
        asNodeArray(child.oneOf).length > 0 ? asNodeArray(child.oneOf) : asNodeArray(child.anyOf)
      if (nested.length > 1) {
        const base = minimalFromSchema(top, root) as JsonObject
        return nested.map((branch, index) => {
          const branchInput = minimalFromSchema(branch, root) as JsonObject
          const input = { ...base, [key]: branchInput }
          const label =
            typeof branchInput.type === 'string'
              ? `${key}:${branchInput.type}`
              : `${key}:${branchLabelFromInput(branchInput, index)}`
          return { label, input }
        })
      }
    }
  }
  const input = minimalFromSchema(top, root)
  return [
    {
      label: 'default',
      input: (typeof input === 'object' && input && !Array.isArray(input)
        ? input
        : {}) as JsonObject
    }
  ]
}

const INPUT_EXAMPLES_OVERRIDE: Record<string, Array<{ label: string; input: JsonObject }>> = {
  skill_config: [
    { label: 'list', input: { action: 'list' } },
    {
      label: 'update',
      input: {
        action: 'update',
        skills: [
          { name: 'weekly-report', enabled: true },
          { name: 'writing-style', enabled: false }
        ]
      }
    }
  ],
  web_search: [
    { label: 'search', input: { type: 'search', query: 'typescript tutorial' } },
    { label: 'fetch', input: { type: 'fetch', url: 'https://example.com/page' } }
  ],
  terminal_run: [
    {
      label:'显式启动交互 Shell',
      input:{command:'powershell -NoProfile',tty:true,maxWaitSeconds:1},
      ok:true,
      data:{terminalId:'term-pty',status:'running',exitCode:null,output:'PS C:\\work> ',readEndPosition:12,hasMoreOutput:false}
    },
    {
      label: 'default',
      input: { command: 'python -c "print(1+1)"', description: '计算 1+1' }
    },
    { label: 'pty', input: { command: 'node -p "process.stdout.isTTY"', tty: true } }
  ],
  file_read: [
    { label: 'from_start', input: { sourcePath: '/workspace/readme.md' } },
    {
      label: 'paginated',
      input: { sourcePath: '/workspace/readme.md', startLine: 10, lineCount: 100 }
    }
  ],
  text_file_edit: [
    {
      label: 'edit',
      input: {
        sourcePath: '/workspace/src/config.ts',
        action: 'edit',
        edits: [{ oldText: 'debug: true', newText: 'debug: false' }]
      }
    },
    {
      label: 'create',
      input: {
        sourcePath: '/workspace/notes/todo.md',
        action: 'create',
        content: '# TODO\n\n- [ ] 补全测试\n'
      }
    }
  ],
  kb_search: [
    { label: 'minimal', input: { queryText: '项目架构' } },
    {
      label: 'full_options',
      input: {
        queryText: '项目架构',
        strategy: 'semantic',
        limit: 5,
        sourceType: 'file',
        documentIds: ['doc-1']
      }
    }
  ],
  update_plan: [
    {
      label: 'default',
      input: {
        plan: [
          { title: '分析需求', status: 'done' },
          { title: '实施修改', status: 'todo' }
        ],
        progress: '已完成分析，正在修改文件'
      }
    }
  ]
}

/** renderer 实际读取的字段 */
const OUTPUT_FIELDS: Record<string, OutField[]> = {
  skill_config: [
    { path: '[].name / [].enabled', description: '只读配置：已发现 Skill 对当前伙伴的启用配置' },
    { path: '{}', description: '批量修改成功，无额外字段' }
  ],
  terminal_run: [
    { path: 'status', description: "'running' | 'succeeded' | 'failed' | 'cancelled'" },
    { path: 'terminalId', description: '终端会话 ID' },
    { path: 'exitCode', description: '已结束命令的退出码，运行中为 null' },
    { path: 'readEndPosition', description: '读取结束位置' },
    { path: 'hasMoreOutput', description: '是否还有更多输出' },
    { path: 'skippedChars?', description: '本次请求因历史淘汰缺失的字符数' },
    { path: 'output', description: '增量输出文本' }
  ],
  terminal_write_stdin: [
    {path:'terminalId?',description:'仍在运行或有剩余输出时返回'},
    { path: 'status', description: '同上' },
    { path: 'exitCode', description: '已结束命令的退出码，运行中为 null' },
    { path: 'readEndPosition', description: '读取结束位置' },
    { path: 'hasMoreOutput', description: '是否还有更多输出' },
    { path: 'skippedChars?', description: '本次请求因历史淘汰缺失的字符数' },
    { path: 'output', description: '增量输出文本' }
  ],
  file_read: [
    { path: 'content', description: '读取文本' },
    { path: 'startLine / endLine', description: '行范围' },
    { path: 'totalLines', description: '总行数' },
    { path: 'nextStartLine?', description: '续读行号' },
    { path: 'outputLimit?', description: '因字符预算提前分页时的上限' }
  ],
  text_file_edit: [{ path: '—', description: '固定文案，不读 data' }],
  kb_search: [
    { path: 'items[].documentId?', description: '文档 ID' },
    { path: 'items[].documentName', description: '文档名' },
    { path: 'items[].sourceType?', description: '来源类型' },
    { path: 'items[].filePath? / sourceUrl?', description: '路径或 URL' },
    { path: 'items[].text', description: '片段正文' }
  ],
  kb_list_documents: [
    { path: 'total', description: '文档总数' },
    { path: 'items[].id', description: '文档 ID' },
    { path: 'items[].name', description: '文档名' },
    { path: 'items[].sourceType', description: '来源类型' },
    { path: 'items[].filePath? / sourceUrl?', description: '路径或 URL' }
  ],
  web_search: [
    { path: 'args.type', description: 'search | fetch' },
    { path: 'query / results[]', description: 'search：关键词与 SERP 列表' },
    { path: 'results[].rank / title / url / snippet?', description: 'search 候选' },
    {
      path: 'requestedUrl / finalUrl / title? / markdown / links / publishedAt?',
      description: 'fetch 单页正文'
    },
    { path: 'error?', description: '失败文案' }
  ],
  cua_get_api_reference: [{ path: 'text / error?', description: '当前平台说明或错误正文' }],
  cua_run_code: [
    { path: 'text / images[]? / error?', description: '程序结果、窗口图片引用或错误正文' }
  ],
  browser_use: [
    { path: 'error?', description: '失败文案（含 act 执行失败）' },
    { path: 'action', description: 'navigate | extract | observe | act' },
    { path: 'page.url / page.title?', description: '当前页' },
    { path: 'content', description: 'extract 正文' },
    { path: 'actions[].description', description: 'observe 候选动作' },
    {
      path: 'message / actionDescription',
      description: 'act 执行说明（成败由 ToolCallResult.ok 表达）'
    }
  ],
  generate_image: [{ path: 'actualSize?', description: '指定尺寸与成品不同时返回的实际像素宽x高' }],
  load_toolset: [{ path: 'args.toolsetNames', description: '加载的工具包名称' }],
  load_skill: [
    {
      path: 'loadedSkillNames / skippedDuplicateSkillNames',
      description: '新加载与已加载技能名称'
    },
    {
      path: 'unavailableSkills[]',
      description: 'name / error：不可用技能及原因；正文不写入历史反馈'
    }
  ],
  update_plan: [{ path: '—', description: '固定文案，不读 data' }],
  read_image: [
    { path: 'error?', description: '失败原因；免费目录明确无视觉能力时说明模型限制' },
    { path: 'images[].path', description: '图片路径' },
    { path: 'images[].width / height', description: '尺寸' },
    { path: 'images[].mimeType', description: 'MIME' }
  ]
}

const OUTPUT_CASES: Record<string, OutputCase[]> = {
  skill_config: [
    {
      label: '全部启用状态',
      ok: true,
      input: { action: 'list' },
      data: [
        { name: 'weekly-report', enabled: true },
        { name: 'project-review', enabled: false }
      ]
    },
    { label: '空列表', ok: true, input: { action: 'list' }, data: [] },
    {
      label: '批量更新',
      ok: true,
      input: {
        action: 'update',
        skills: [
          { name: 'weekly-report', enabled: true },
          { name: 'writing-style', enabled: false }
        ]
      },
      data: {}
    },
    {
      label: '预算拒绝，整批不变',
      ok: false,
      input: { action: 'update', skills: [{ name: 'weekly-report', enabled: true }] },
      data: { error: '技能说明超过 64 KiB（70000 字节）' }
    }
  ],
  terminal_run: [
    {
      label:'显式启动交互 Shell',
      input:{command:'powershell -NoProfile',tty:true,maxWaitSeconds:1},
      ok:true,
      data:{terminalId:'term-pty',status:'running',exitCode:null,output:'PS C:\\work> ',readEndPosition:12,hasMoreOutput:false}
    },
    {
      label: '命令执行中（长命令让出控制权）',
      input: {
        command: 'pnpm install',
        workdir: '/workspace/project',
        description: '安装项目依赖，命令可能持续输出数秒'
      },
      ok: true,
      data: {
        terminalId: 'term-a1b2c3',
        status: 'running',
        exitCode: null,
        output: [
          'Lockfile is up to date, resolution step is skipped',
          'Progress: resolved 1, reused 0, downloaded 0, added 0',
          'Packages: +128',
          '++++++++++++++++++++++++++++++++++++++++',
          'Downloading @esbuild/win32-x64@0.25.9: 5.12 MB/5.12 MB, done',
          'Progress: resolved 128, reused 96, downloaded 12, added 48'
        ].join('\n'),
        readEndPosition: 312,
        hasMoreOutput: true
      }
    },
    {
      label: '滚动历史淘汰（正文节选）',
      input: { command: 'pnpm test' },
      ok: true,
      data: {
        terminalId: 'term-history',
        status: 'succeeded',
        exitCode: 0,
        output: '...test output...',
        readEndPosition: 3416000,
        skippedChars: 3400000,
        hasMoreOutput: true
      }
    },
    {
      label: '命令成功完成（测试通过）',
      input: {
        command: 'pnpm exec vitest run tests/case/unit/ai/terminal-tool-contract.test.ts',
        description: '运行 terminal 契约单元测试，确认四态 status 与 payload 字段'
      },
      ok: true,
      data: {
        terminalId: 'term-a1b2c3',
        status: 'succeeded',
        exitCode: 0,
        output: [
          '',
          ' RUN  v4.0.18 D:/1-work-space/Ncurator-Desktop',
          '',
          ' ✓ tests/case/unit/ai/terminal-tool-contract.test.ts (5 tests) 6ms',
          '',
          ' Test Files  1 passed (1)',
          '      Tests  5 passed (5)',
          '   Start at  18:18:34',
          '   Duration  701ms',
          ''
        ].join('\n'),
        readEndPosition: 248,
        hasMoreOutput: false
      }
    },
    {
      label: '命令失败（非零退出码）',
      input: {
        command: 'pnpm exec vitest run tests/case/unit/app.test.ts',
        description: '运行 app 单元测试，预期因断言失败而返回 failed'
      },
      ok: true,
      data: {
        terminalId: 'term-a1b2c3',
        status: 'failed',
        exitCode: 1,
        output: [
          '',
          ' FAIL  tests/case/unit/app.test.ts > compile > should pass typecheck',
          'AssertionError: expected true to be false',
          ' ❯ tests/case/unit/app.test.ts:42:5',
          "     40|   it('should pass typecheck', () => {",
          '     41|     const ok = validateProject()',
          '     42|     expect(ok).toBe(false)',
          '       |     ^',
          '',
          ' Test Files  1 failed (1)',
          '      Tests  1 failed | 2 passed (3)',
          ''
        ].join('\n'),
        readEndPosition: 386,
        hasMoreOutput: false
      }
    },
    {
      label: '命令执行失败（非零退出）',
      input: {
        command: 'node -e "process.exit(2)"',
        description: '故意以非零退出码结束，验证 failed 状态回流'
      },
      ok: true,
      data: {
        terminalId: 'term-fail-exit',
        status: 'failed',
        exitCode: 2,
        output: '',
        readEndPosition: 0,
        hasMoreOutput: false
      }
    }
  ],
  terminal_write_stdin: [
    {
      label:'向 PTY 发送输入',
      input:{terminalId:'term-pty',chars:'2+3\r',readEndPosition:12},
      ok:true,
      data:{terminalId:'term-pty',status:'running',exitCode:null,output:'',readEndPosition:12,hasMoreOutput:false}
    },
    {
      label:'中断前台程序，Shell 仍在运行',
      input:{terminalId:'term-pty',action:'interrupt',readEndPosition:12},
      ok:true,
      data:{terminalId:'term-pty',status:'running',exitCode:null,output:'^C\n',readEndPosition:15,hasMoreOutput:false}
    },
    {
      label:'关闭终端',
      input:{terminalId:'term-pty',action:'close',readEndPosition:15},
      ok:true,
      data:{terminalId:'term-pty',status:'cancelled',exitCode:130,output:'',readEndPosition:15,hasMoreOutput:false}
    },
    {
      label: '增量读取（命令仍在运行）',
      input: { terminalId: 'term-a1b2c3', readEndPosition: 312 },
      ok: true,
      data: {
        terminalId:'term-a1b2c3',status: 'running',
        exitCode: null,
        output: [
          'Progress: resolved 128, reused 96, downloaded 24, added 96',
          'Progress: resolved 128, reused 96, downloaded 31, added 118',
          'Progress: resolved 128, reused 96, downloaded 32, added 128, done',
          'node_modules/.pnpm postinstall$ node scripts/postinstall.mjs',
          'node_modules/.pnpm postinstall: Done'
        ].join('\n'),
        readEndPosition: 548,
        hasMoreOutput: true
      }
    },
    {
      label: '读取完成（命令已结束）',
      input: { terminalId: 'term-a1b2c3', readEndPosition: 548, maxWaitSeconds: 60 },
      ok: true,
      data: {
        status: 'succeeded',
        exitCode: 0,
        output: [
          '',
          'dependencies:',
          '+ typescript 5.9.2',
          '+ vitest 4.0.18',
          '',
          'Done in 8.4s using pnpm v10.15.0',
          ''
        ].join('\n'),
        readEndPosition: 642,
        hasMoreOutput: false
      }
    },
    {
      label: '读取失败',
      input: { terminalId: 'term-expired' },
      ok: false,
      data: { error: 'terminal_not_found' }
    }
  ],
  file_read: [
    {
      label: '首次读取（字符预算提前分页，正文节选）',
      input: { sourcePath: '/workspace/docs/architecture.md' },
      ok: true,
      data: {
        content: [
          '# NCurator Architecture',
          '',
          '## AI Runtime',
          '',
          'Tools return structured data, then modelResult renders compact text.',
          '',
          '## Storage',
          '',
          'SQLite stores runs; LanceDB stores embeddings.'
        ].join('\n'),
        startLine: 1,
        endLine: 9,
        totalLines: 48,
        outputLimit: 32000,
        nextStartLine: 10
      }
    },
    {
      label: '分页续读',
      input: {
        sourcePath: '/workspace/docs/architecture.md',
        startLine: 10,
        lineCount: 6
      },
      ok: true,
      data: {
        content: [
          '## Terminal',
          '',
          'Persistent sessions support incremental reads via terminal_write_stdin.',
          '',
          'Status uses running | succeeded | failed | cancelled.',
          ''
        ].join('\n'),
        startLine: 10,
        endLine: 15,
        totalLines: 48
      }
    },
    { label: '读取失败', ok: false, data: { error: 'ENOENT: no such file or directory' } }
  ],
  text_file_edit: [
    {
      label: '批量替换成功',
      input: {
        sourcePath: '/workspace/src/config.ts',
        action: 'edit',
        edits: [{ oldText: 'debug: true', newText: 'debug: false' }]
      },
      ok: true,
      data: {}
    },
    { label: '编辑失败', ok: false, data: { error: '在 example 中找不到指定的 oldText。请使用文件原文，不要包含 file_read 仅用于展示的行号。' } }
  ],
  kb_search: [
    {
      label: '有结果（多文档命中）',
      input: { queryText: 'terminal 四态 status 契约', strategy: 'semantic', limit: 5 },
      ok: true,
      data: {
        total: 2,
        items: [
          {
            id: 'chunk-17',
            text: 'Terminal 工具输出 status 为 running | succeeded | failed | cancelled；结束时返回 exitCode，terminal_run 仅在可续读时向模型提供 terminalId。',
            documentName: 'architecture.md',
            documentId: 'doc-arch',
            sourceType: 'file',
            filePath: '/workspace/docs/architecture.md'
          },
          {
            id: 'chunk-42',
            text: 'modelResult 对 terminal 使用 C 类渲染：正文输出后追加 [status: …]、[terminalId: …] 等方括号 marker。',
            documentName: 'ai-tool-prompt-audit.md',
            documentId: 'doc-audit',
            sourceType: 'file',
            filePath: '/workspace/doc/ai-tool-prompt-audit.md'
          }
        ]
      }
    },
    { label: '无结果', ok: true, data: { total: 0, items: [] } },
    { label: '检索失败', ok: false, data: { error: '知识库索引正在更新，请等待索引更新完成后再搜索。' } }
  ],
  kb_list_documents: [
    {
      label: '有文档',
      ok: true,
      data: {
        total: 3,
        items: [
          {
            id: 'doc-arch',
            name: 'architecture.md',
            sourceType: 'file',
            filePath: '/workspace/docs/architecture.md',
            createdAt: 1725000000000,
            importStatus: 1
          },
          {
            id: 'doc-prd',
            name: 'workbench.md',
            sourceType: 'file',
            filePath: '/workspace/docs/prd/workbench.md',
            createdAt: 1725003600000,
            importStatus: 1
          },
          {
            id: 'doc-web',
            name: 'Release Notes',
            sourceType: 'url',
            sourceUrl: 'https://example.com/releases/v1.2',
            createdAt: 1725007200000,
            importStatus: 1
          }
        ]
      }
    },
    { label: '空列表', ok: true, data: { total: 0, items: [] } }
  ],
  web_search: [
    {
      label: 'search',
      input: { type: 'search', query: 'DeepSeek 最近融资' },
      ok: true,
      data: {
        query: 'DeepSeek 最近融资',
        results: [
          {
            rank: 1,
            title: 'DeepSeek 510亿A轮融资全解析',
            url: 'https://example.com/deepseek-funding',
            snippet: 'DeepSeek 完成首轮外部融资 510 亿元。'
          },
          {
            rank: 2,
            title: 'DeepSeek 融资详情',
            url: 'https://example.com/deepseek-details',
            snippet: '融资细节与投资方名单。'
          }
        ]
      }
    },
    {
      label: 'fetch',
      input: { type: 'fetch', url: 'https://example.com/deepseek-funding' },
      ok: true,
      data: {
        requestedUrl: 'https://example.com/deepseek-funding',
        finalUrl: 'https://example.com/deepseek-funding',
        title: 'DeepSeek 510亿A轮融资全解析',
        markdown: [
          '# DeepSeek 510亿A轮融资全解析',
          '',
          'DeepSeek 完成首轮外部融资 510 亿元，资金将用于算力与研发扩张。'
        ].join('\n'),
        links: { internal: [], external: [] },
        publishedAt: '2026-03-01'
      }
    },
    {
      label: 'fetch 失败',
      input: { type: 'fetch', url: 'https://private.example/internal' },
      ok: false,
      data: {
        error: 'HTTP 403 Forbidden',
        requestedUrl: 'https://private.example/internal',
        finalUrl: 'https://private.example/internal',
        statusCode: 403
      }
    },
    {
      label: 'search 无结果',
      input: { type: 'search', query: 'xyz-no-results-query' },
      ok: false,
      data: { error: 'web_search 没有找到相关结果' }
    }
  ],
  cua_get_api_reference: [{ label: '平台说明', input: {}, ok: true, data: { text: 'cua.getApp' } }],
  cua_run_code: [
    {
      label: '执行程序',
      input: { code: 'inspect(42)', description: '检查执行结果' },
      ok: true,
      data: { text: '42' }
    },
    {
      label: '开关关闭',
      input: { code: 'inspect(42)', description: '检查执行结果' },
      ok: false,
      data: { error: '用户已在设置中关闭了「允许 AI 操作电脑」。' }
    }
  ],
  browser_use: [
    {
      label: 'navigate',
      ok: true,
      input: { action: 'navigate', url: 'https://example.com/docs' },
      data: {
        action: 'navigate',
        page: { url: 'https://example.com/docs', title: 'Example Docs — Getting Started' }
      }
    },
    {
      label: 'extract',
      ok: true,
      input: { action: 'extract', instruction: '提取安装步骤与注意事项' },
      data: {
        action: 'extract',
        page: { url: 'https://example.com/docs/install', title: 'Install Guide' },
        content: [
          '## Prerequisites',
          '',
          '- Node.js 20+',
          '- pnpm 10+',
          '',
          '## Steps',
          '',
          '1. Clone the repository',
          '2. Run `pnpm install`',
          '3. Run `pnpm dev` to start the desktop app',
          '',
          'Note: first launch may download embedding models (~400 MB).'
        ].join('\n')
      }
    },
    {
      label: 'observe',
      ok: true,
      input: { action: 'observe', instruction: '列出可点击的提交与取消按钮' },
      data: {
        action: 'observe',
        page: { url: 'https://example.com/form', title: 'Contact Form' },
        actions: [
          { description: 'Click primary button "Submit"' },
          { description: 'Click secondary button "Cancel"' },
          { description: 'Focus text field "Email address"' }
        ]
      }
    },
    {
      label: 'act 成功',
      ok: true,
      input: { action: 'act', instruction: '在 Email 输入框填入 test@example.com 并点击 Submit' },
      data: {
        action: 'act',
        page: { url: 'https://example.com/form', title: 'Contact Form' },
        message: 'Filled email and clicked Submit',
        actionDescription: 'Type test@example.com into Email field, then click Submit'
      }
    },
    {
      label: 'act 失败',
      ok: false,
      input: { action: 'act', instruction: '点击不存在的 Confirm 按钮' },
      data: {
        action: 'act',
        page: { url: 'https://example.com/form', title: 'Contact Form' },
        message: 'Element not found: button[name="Confirm"]',
        actionDescription: 'Click button[name="Confirm"]',
        error: 'Element not found: button[name="Confirm"]'
      }
    },
    { label: '浏览器错误', ok: false, data: { error: 'browser_use 服务不可用' } }
  ],
  generate_image: [
    {
      label: '生成成功',
      input: { prompt: '白底蓝色陶瓷杯', outputPath: '/workspace/cup.png' },
      ok: true,
      data: {}
    },
    {
      label: '成品尺寸有调整',
      input: { prompt: '白底蓝色陶瓷杯', outputPath: '/workspace/cup.png', size: '1600x1000' },
      ok: true,
      data: { actualSize: '1536x1024' }
    },
    {
      label: '未登录',
      input: { prompt: '白底蓝色陶瓷杯', outputPath: '/workspace/cup.png' },
      ok: false,
      data: { error: '请提示用户登录后才能使用' }
    }
  ],
  load_toolset: [
    {
      label: '成功',
      input: { toolsetNames: ['skill-management', 'scheduled-tasks'] },
      ok: true,
      data: {}
    }
  ],
  load_skill: [
    {
      label: '说明加载',
      input: { skillNames: ['weekly-report'] },
      ok: true,
      data: {
        loadedSkillNames: ['weekly-report'],
        skippedDuplicateSkillNames: [],
        unavailableSkills: []
      }
    }
  ],
  update_plan: [{ label: '成功', ok: true, data: {} }],
  read_image: [
    {
      label: '加载成功',
      input: {
        images: [
          { path: '/workspace/screenshots/workbench-run.png' },
          { path: '/workspace/screenshots/terminal-output.png' }
        ]
      },
      ok: true,
      data: {
        images: [
          {
            path: '/workspace/screenshots/workbench-run.png',
            mimeType: 'image/png',
            sizeBytes: 248_320,
            width: 1440,
            height: 900
          },
          {
            path: '/workspace/screenshots/terminal-output.png',
            mimeType: 'image/png',
            sizeBytes: 96_512,
            width: 960,
            height: 540
          }
        ]
      }
    },
    { label: '无图片', ok: true, data: { images: [] } }
  ]
}

const mdCode = (lang: string, content: string): string =>
  `\`\`\`${lang}\n${content.trimEnd()}\n\`\`\``

const buildExamples = (toolName: string, spec: HumanToolSpec): ExampleCase[] => {
  const inputExamples = INPUT_EXAMPLES_OVERRIDE[toolName] || extractUnionExamples(spec.inputSchema)
  const outputCases = OUTPUT_CASES[toolName] || []

  if (outputCases.length === 0) {
    return inputExamples.map(({ label, input }) => ({ label, ok: true, input, data: {} }))
  }

  return outputCases.map((c) => {
    const matched =
      inputExamples.find((ex) => {
        if (c.args?.type && ex.input.type === c.args.type) return true
        if (c.args?.action && ex.input.action === c.args.action) return true
        if (c.args?.query && 'query' in ex.input && !('url' in ex.input)) return true
        if (c.args?.url && 'url' in ex.input) return true
        return false
      }) || inputExamples[0]
    return {
      label: c.label,
      ok: c.ok,
      input: c.input ?? { ...(matched?.input || {}), ...(c.args || {}) },
      data: c.data
    }
  })
}

const formatInputFields = (rows: FieldRow[]): string => {
  if (rows.length === 0) return '_（无）_'
  return rows
    .map(
      (row) =>
        `- \`${row.path}\` · ${row.type} · ${row.required ? '必填' : '可选'} · ${row.description || '—'}`
    )
    .join('\n')
}

const formatOutputFields = (toolName: string): string => {
  const fields = OUTPUT_FIELDS[toolName]
  if (!fields || fields.length === 0) return '_（无）_'
  return fields.map((f) => `- \`${f.path}\` · ${f.description}`).join('\n')
}

const renderToolSection = (toolName: string): string => {
  const spec = getToolSpec(toolName)
  if (!spec) return `## ${toolName}\n\n_未找到_\n`

  const fieldRows =
    collectRootUnionFieldRows(spec.inputSchema) || extractFieldRows(spec.inputSchema)
  const examples = buildExamples(toolName, spec)

  const lines: string[] = []
  lines.push(`## ${toolName}`)
  lines.push(`> ${spec.promptSpec.description}`)
  lines.push('')
  lines.push('### 输入')
  lines.push(formatInputFields(fieldRows))
  lines.push('')
  lines.push('### 输出')
  lines.push(formatOutputFields(toolName))
  lines.push('')
  lines.push('### 示例')

  examples.forEach((ex) => {
    const renderer = ex.ok
      ? spec.modelResult.renderSuccess
      : spec.modelResult.renderError || renderGenericModelError
    const rendered = renderModelResultWith(renderer, {
      toolName,
      args: ex.input,
      data: ex.data
    })
    lines.push(`#### ${ex.label}`)
    lines.push('输入：')
    lines.push(mdCode('json', JSON.stringify(ex.input, null, 2)))
    lines.push('输出：')
    lines.push(mdCode('json', JSON.stringify(ex.data ?? null, null, 2)))
    lines.push('渲染结果：')
    lines.push(mdCode('text', rendered))
    lines.push('')
  })

  return lines.join('\n')
}

const renderSkillPromptExample = (): string => {
  const directory = path.join(ROOT, 'tests/fixtures/workspace/skills/weekly-report')
  const parsed = parseSkillMarkdown(fs.readFileSync(path.join(directory, 'SKILL.md'), 'utf8'))
  const skill = {
    name: parsed.name,
    description: parsed.description
  }
  const loaded = { skill, body: parsed.body, resourceBase: directory }
  const ctx = {
    partnerId: 'prompt-example',
    partnerName: '周报助手',
    partnerMemory: {
      get: (partnerId: string) => ({
        partnerId,
        enabled: true,
        global: { confirmed: '先给结论，使用简体中文。', revision: 0 },
        partner: { confirmed: '每周整理项目进展和风险。', draft: null, revision: 0 }
      }),
      propose: () => undefined
    },
    platform: 'macos' as const,
    userSkillService: {
      getRootDirectory: () => path.dirname(directory),
      listEnabled: () => [skill],
      loadEnabled: () => loaded
    }
  }
  const user = buildBrainUserMessageForInput({
    userInput: '按周报规范整理本周进展。事实：完成客户访谈；外部联调延期；下周提交方案。',
    preference: 'default',
    referenceScope: { selectedReferences: [], attachments: [] },
    workspaceRoots: ['/workspace/project'],
    runStartedAt: Date.parse('2026-10-23T01:00:00Z')
  })
  const before = buildBrainSystemPrompt({ ctx })
  const after = buildBrainSystemPrompt({ ctx, loadedSkills: [loaded] })
  const messages = [
    { role: 'system', content: after },
    { role: 'user', content: user },
    {
      role: 'assistant',
      content: '',
      toolCalls: [
        {
          id: 'call-skill',
          name: 'load_skill',
          arguments: JSON.stringify({ skillNames: [skill.name] })
        }
      ]
    },
    { role: 'tool', toolCallId: 'call-skill', content: `Loaded: ${skill.name}.` }
  ]
  const exampleRoot = path.join(ROOT, '.codex-tmp/skill-prompt-example')
  fs.mkdirSync(exampleRoot, { recursive: true })
  fs.writeFileSync(
    path.join(exampleRoot, 'example-notes.txt'),
    '示例通过当前生产提示词组装函数与周报 fixture 生成，未调用模型。actual-model-* 文件来自真实 AI live 请求（如已执行）。\n'
  )
  fs.writeFileSync(
    path.join(exampleRoot, 'loader-descriptions.json'),
    JSON.stringify(
      ['load_toolset', 'load_skill'].map((name) => getToolSpec(name)?.promptSpec),
      null,
      2
    )
  )
  fs.writeFileSync(path.join(exampleRoot, 'system-before-load.txt'), before)
  fs.writeFileSync(path.join(exampleRoot, 'system-after-load.txt'), after)
  fs.writeFileSync(
    path.join(exampleRoot, 'messages-after-load.json'),
    JSON.stringify(messages, null, 2)
  )
  fs.writeFileSync(
    path.join(exampleRoot, 'messages-before-load.json'),
    JSON.stringify(
      messages
        .slice(0, 2)
        .map((message, index) => (index === 0 ? { ...message, content: before } : message)),
      null,
      2
    )
  )
  return [
    '# Skill 加载后的完整提示词示例',
    '示例通过生产提示词组装函数生成；技能来自周报 fixture。正文只投递在首条 System，历史工具结果仅记录名称和加载状态。',
    mdCode('text', after),
    '## 消息数组',
    mdCode('json', JSON.stringify(messages, null, 2))
  ].join('\n\n')
}

const buildDocument = (): string => {
  const lines: string[] = []
  lines.push('# Toolset / Tool 契约审计')
  lines.push('')
  lines.push(`> \`pnpm doc:ai-tool-prompt-audit\` · ${new Date().toISOString()}`)
  lines.push('')

  for (const toolsetId of Object.keys(RUNTIME_TOOLSET_CATALOG) as Array<
    keyof typeof RUNTIME_TOOLSET_CATALOG
  >) {
    const toolset = RUNTIME_TOOLSET_CATALOG[toolsetId]
    const toolNames = listRuntimeToolNamesForToolset(toolsetId)
    lines.push(`# Toolset: ${toolsetId}`)
    lines.push(`> ${toolset.description}`)
    lines.push('')
    for (const toolName of toolNames) {
      lines.push(renderToolSection(toolName))
    }
  }

  lines.push(renderSkillPromptExample())
  return lines.join('\n')
}

const markdown = buildDocument()
fs.mkdirSync(path.dirname(OUT_PATH), { recursive: true })
fs.writeFileSync(OUT_PATH, markdown, 'utf8')
console.log(`Wrote ${OUT_PATH} (${markdown.length.toLocaleString()} chars)`)
