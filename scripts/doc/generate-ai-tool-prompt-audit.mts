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
import { convertToOpenAIFunction } from '@langchain/core/utils/function_calling'
import type { z } from 'zod/v4'
import {
  RUNTIME_TOOLSET_CATALOG,
  listRuntimeToolNamesForToolset
} from '../../src/main/services/ai/human/toolsets'
import { getToolSpec, resolveToolSchema } from '../../src/main/services/ai/human/tools/registry'
import {
  renderGenericModelError,
  renderModelResultWith
} from '../../src/main/services/ai/human/shared/modelToolResultRenderers'
import type { JsonObject, JsonValue } from '../../src/shared/types'
import { getAiRuntimePlatform } from '../../src/main/services/ai/utils/platform'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '../..')
const OUT_PATH = path.join(ROOT, 'doc/ai-tool-prompt-audit.md')

type OutField = { path: string; description: string }
type OutputCase = {
  label: string
  ok: boolean
  input?: JsonObject
  data?: JsonValue
}
type ExampleCase = { label: string; ok: boolean; input: JsonObject; data?: JsonValue }

/** renderer 实际读取的字段 */
const OUTPUT_FIELDS: Record<string, OutField[]> = {
  read_chat_history: [{ path: 'text', description: '当前伙伴的主对话原文及可选续读标记' }],
  skill_list: [
    { path: '[].name / [].enabled', description: '只读配置：已发现 Skill 对当前伙伴的启用配置' }
  ],
  skill_update: [{ path: '{}', description: '批量修改成功，无额外字段' }],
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
    { path: 'terminalId?', description: '仍在运行或有剩余输出时返回' },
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
  file_write: [{ path: 'changeCount', description: '整篇写入计为一次' }],
  file_edit: [{ path: 'changeCount', description: '实际替换数' }],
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
    { path: 'query / results[]', description: 'search：关键词与 SERP 列表' },
    { path: 'results[].rank / title / url / snippet?', description: 'search 候选' }
  ],
  web_fetch: [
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
  browser_open: [{ path: 'tabId / page', description: '标签页与最终地址' }],
  browser_inspect: [{ path: 'content / actions[]', description: '正文或候选动作' }],
  browser_list_tabs: [{ path: 'tabs[]', description: '标签页信息' }],
  browser_act: [{ path: 'executed / message', description: '动作与结果' }],
  browser_act_instruction: [{ path: 'message', description: '执行结果' }],
  browser_scroll: [{ path: 'message', description: '滚动结果' }],
  browser_screenshot: [{ path: 'path', description: '截图路径' }],
  scheduled_task_list: [{ path: 'tasks[]', description: '当前伙伴的任务' }],
  scheduled_task_create: [{ path: 'id', description: '新任务 ID' }],
  scheduled_task_update: [{ path: 'id', description: '更新的任务 ID' }],
  scheduled_task_delete: [{ path: 'id', description: '删除的任务 ID' }],
  ask_user_question: [{ path: 'interactionId / status', description: '提问回执' }],
  delegate_to_subagent: [{ path: 'children[]', description: '子伙伴信息' }],
  memory: [{ path: '{}', description: '提交回执' }],
  list_agent: [{ path: 'agents[]', description: '子伙伴列表' }],
  load_toolset: [
    {
      path: 'loadedToolsetIds / skippedDuplicateToolsetIds / evictedToolsetIds / skippedUnknownToolsetNames',
      description: '新增、已加载、移出与不可用的工具组'
    }
  ],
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

const tabId = 'tab_1'
const page = { title: '文档', url: 'https://example.com/docs' }
const tab = { tabId, page }
const candidate = {
  actionId: 'obs_1',
  description: '提交',
  method: 'click',
  arguments: [],
  selector: '#submit'
}
const OUTPUT_CASES: Record<string, OutputCase[]> = {
  read_chat_history: [
    {
      label: '关键词',
      ok: true,
      input: { query: '签到' },
      data: '[主对话 · 2025-04-12 18:26]\n用户\n> 签到如何核对？\n助手\n> 先核对手机号后四位。'
    },
    { label: '无记录', ok: true, input: {}, data: '当前伙伴暂无可读取的历史对话。' }
  ],
  skill_list: [
    {
      label: '全部启用状态',
      ok: true,
      input: {},
      data: [
        { name: 'weekly-report', enabled: true },
        { name: 'project-review', enabled: false }
      ]
    },
    { label: '空列表', ok: true, input: {}, data: [] }
  ],
  skill_update: [
    {
      label: '批量更新',
      ok: true,
      input: {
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
      input: { skills: [{ name: 'weekly-report', enabled: true }] },
      data: { error: '技能说明超过 64 KiB（70000 字节）' }
    }
  ],
  terminal_run: [
    {
      label: '显式启动交互 Shell',
      input: { command: 'powershell -NoProfile', tty: true, maxWaitSeconds: 1 },
      ok: true,
      data: {
        terminalId: 'term-pty',
        status: 'running',
        exitCode: null,
        output: 'PS C:\\work> ',
        readEndPosition: 12,
        hasMoreOutput: false
      }
    },
    {
      label: '命令执行中（长命令让出控制权）',
      input: {
        command: 'pnpm install',
        workdir:
          getAiRuntimePlatform() === 'windows' ? 'C:\\workspace\\project' : '/workspace/project',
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
      label: '默认续读，进程退出且没有新增输出',
      input: { terminalId: 'term-a1b2c3' },
      ok: true,
      data: {
        status: 'failed',
        exitCode: 1,
        output: '',
        readEndPosition: 312,
        hasMoreOutput: false
      }
    },
    {
      label: '向 PTY 发送输入',
      input: { terminalId: 'term-pty', chars: '2+3\r', readEndPosition: 12 },
      ok: true,
      data: {
        terminalId: 'term-pty',
        status: 'running',
        exitCode: null,
        output: '',
        readEndPosition: 12,
        hasMoreOutput: false
      }
    },
    {
      label: '中断前台程序，Shell 仍在运行',
      input: { terminalId: 'term-pty', action: 'interrupt', readEndPosition: 12 },
      ok: true,
      data: {
        terminalId: 'term-pty',
        status: 'running',
        exitCode: null,
        output: '^C\n',
        readEndPosition: 15,
        hasMoreOutput: false
      }
    },
    {
      label: '关闭终端',
      input: { terminalId: 'term-pty', action: 'close', readEndPosition: 15 },
      ok: true,
      data: {
        terminalId: 'term-pty',
        status: 'cancelled',
        exitCode: 130,
        output: '',
        readEndPosition: 15,
        hasMoreOutput: false
      }
    },
    {
      label: '增量读取（命令仍在运行）',
      input: { terminalId: 'term-a1b2c3', readEndPosition: 312 },
      ok: true,
      data: {
        terminalId: 'term-a1b2c3',
        status: 'running',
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
      label: '读取位置超出当前输出末尾，保留未读内容',
      input: { terminalId: 'term-a1b2c3', readEndPosition: 999 },
      ok: false,
      data: {
        error:
          'readEndPosition 超出当前输出范围，当前末尾位置为 642。\n省略 readEndPosition 可从上次交付位置 548 继续读取。'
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
  file_write: [
    {
      label: '创建',
      ok: true,
      input: { mode: 'create', sourcePath: '/workspace/notes.md', content: '# 记录' },
      data: { changeCount: 1 }
    },
    {
      label: '改写',
      ok: true,
      input: { mode: 'rewrite', sourcePath: '/workspace/notes.md', content: '# 新记录' },
      data: { changeCount: 1 }
    }
  ],
  file_edit: [
    {
      label: '批量替换成功',
      input: {
        sourcePath: '/workspace/src/config.ts',

        edits: [{ oldText: 'debug: true', newText: 'debug: false' }]
      },
      ok: true,
      data: { changeCount: 1 }
    },
    {
      label: '全文替换',
      ok: true,
      input: {
        sourcePath: '/workspace/notes.md',
        match: 'all',
        edits: [{ oldText: '记录', newText: '纪要' }]
      },
      data: { changeCount: 2 }
    },
    {
      label: '编辑失败',
      ok: false,
      data: {
        error:
          '在 example 中找不到指定的 oldText。请使用文件原文，不要包含 file_read 仅用于展示的行号。'
      }
    }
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
    {
      label: '检索失败',
      ok: false,
      data: { error: '知识库索引正在更新，请等待索引更新完成后再搜索。' }
    }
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
      input: { query: 'DeepSeek 最近融资' },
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
      label: '无结果',
      ok: true,
      input: { query: '无匹配的标题' },
      data: { query: '无匹配的标题', results: [] }
    }
  ],
  web_fetch: [
    {
      label: 'fetch',
      input: { url: 'https://example.com/deepseek-funding' },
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
      input: { url: 'https://private.example/internal' },
      ok: false,
      data: {
        error: 'HTTP 403 Forbidden',
        requestedUrl: 'https://private.example/internal',
        finalUrl: 'https://private.example/internal',
        statusCode: 403
      }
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
  browser_open: [
    { label: '打开页面', input: { url: page.url }, ok: true, data: { action: 'navigate', ...tab } }
  ],
  browser_list_tabs: [
    {
      label: '列出标签页',
      input: {},
      ok: true,
      data: { action: 'list_tabs', tabs: [{ tabId, ...page, active: true }] }
    }
  ],
  browser_inspect: [
    {
      label: '读取',
      input: { tabId, mode: 'extract', instruction: '提取正文' },
      ok: true,
      data: { action: 'extract', ...tab, content: '安装说明' }
    },
    {
      label: '观察',
      input: { tabId, mode: 'observe', instruction: '查找提交按钮' },
      ok: true,
      data: { action: 'observe', ...tab, actions: [candidate] }
    }
  ],
  browser_act: [
    {
      label: '点击',
      input: { actionId: candidate.actionId },
      ok: true,
      data: {
        action: 'act',
        ...tab,
        message: '已点击',
        actionDescription: candidate.description,
        executed: candidate
      }
    },
    {
      label: '引用失效',
      input: { actionId: 'obs_old' },
      ok: false,
      data: { error: '该 actionId 已过期或不存在，本次未执行。请在目标页重新观察。' }
    }
  ],
  browser_act_instruction: [
    {
      label: '按说明操作',
      input: { tabId, instruction: '展开菜单' },
      ok: true,
      data: {
        action: 'act_instruction',
        ...tab,
        message: '菜单已展开',
        actionDescription: '展开菜单'
      }
    }
  ],
  browser_scroll: [
    {
      label: '滚动',
      input: { tabId },
      ok: true,
      data: { action: 'scroll', ...tab, message: '已向下滚动' }
    }
  ],
  browser_screenshot: [
    {
      label: '截图',
      input: { tabId },
      ok: true,
      data: { action: 'screenshot', ...tab, path: '/workspace/page.png' }
    }
  ],
  scheduled_task_list: [
    {
      label: '查询',
      input: {},
      ok: true,
      data: {
        tasks: [
          {
            id: 't1',
            name: '晨报',
            description: '整理今日安排',
            scheduleType: 'daily',
            weekday: null,
            timeOfDay: '09:00',
            enabled: true
          }
        ]
      }
    }
  ],
  scheduled_task_create: [
    {
      label: '每天',
      input: { name: '晨报', description: '整理今日安排', day: 'daily', timeOfDay: '09:00' },
      ok: true,
      data: { id: 't1' }
    }
  ],
  scheduled_task_update: [
    { label: '改为周一', input: { id: 't1', day: 'monday' }, ok: true, data: { id: 't1' } }
  ],
  scheduled_task_delete: [{ label: '删除', input: { id: 't1' }, ok: true, data: { id: 't1' } }],
  ask_user_question: [
    {
      label: '询问',
      input: {
        questions: [{ question: '选择交付格式', options: [{ label: '文档' }, { label: '表格' }] }]
      },
      ok: true,
      data: { interactionId: 'q1', status: 'sent' }
    }
  ],
  memory: [
    { label: '追加', input: { action: 'append', content: '偏好简短回答' }, ok: true, data: {} },
    {
      label: '替换',
      input: { action: 'edit', edits: [{ oldText: '简短', newText: '详细' }] },
      ok: true,
      data: {}
    }
  ],
  list_agent: [
    {
      label: '查询排队中的子伙伴',
      input: {},
      ok: true,
      data: { agents: [{ agentId: 'a1', name: '校对', task: '核对原文', status: 'queued' }] }
    }
  ],
  delegate_to_subagent: [
    {
      label: '新建',
      input: { agents: [{ name: '校对', instruction: '核对原文' }] },
      ok: true,
      data: { children: [{ agentId: 'a1', name: '校对' }] }
    },
    {
      label: '续接',
      input: { agents: [{ agentId: 'a1', instruction: '复查修订稿' }] },
      ok: true,
      data: { children: [{ agentId: 'a1', name: '校对' }] }
    }
  ],
  load_toolset: [
    {
      label: '成功',
      input: { toolsetNames: ['browser'] },
      ok: true,
      data: {
        loadedToolsetIds: ['browser'],
        skippedDuplicateToolsetIds: [],
        evictedToolsetIds: ['skill-management'],
        skippedUnknownToolsetNames: []
      }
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
  update_plan: [
    {
      label: '成功',
      input: {
        plan: [
          { title: '分析需求', status: 'done' },
          { title: '实施修改', status: 'doing' }
        ]
      },
      ok: true,
      data: {}
    }
  ],
  read_image: [
    {
      label: '加载成功',
      input: {
        paths: [
          '/workspace/screenshots/workbench-run.png',
          '/workspace/screenshots/terminal-output.png'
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

const buildExamples = (toolName: string, schema: z.ZodObject): ExampleCase[] => {
  const cases = OUTPUT_CASES[toolName]
  if (!cases?.length) throw new Error('缺少工具示例 ' + toolName)
  return cases.map((c) => {
    const input = c.input ?? cases[0].input ?? {}
    const checked = schema.safeParse(input)
    if (!checked.success) throw new Error(toolName + ' ' + c.label + ' ' + checked.error.message)
    return { ...c, input }
  })
}

const formatOutputFields = (toolName: string): string => {
  const fields = OUTPUT_FIELDS[toolName]
  if (!fields || fields.length === 0) return '_（无）_'
  return fields.map((f) => `- \`${f.path}\` · ${f.description}`).join('\n')
}

const renderToolSection = (toolName: string): string => {
  const spec = getToolSpec(toolName)
  if (!spec) throw new Error('工具未注册 ' + toolName)

  const definition = (isSubagent: boolean): { schema: z.ZodObject; json: string } => {
    const schema = resolveToolSchema(spec, { platform: getAiRuntimePlatform(), isSubagent })
    const { parameters } = convertToOpenAIFunction({
      name: toolName,
      description: spec.description,
      schema
    })
    return { schema, json: mdCode('json', JSON.stringify(parameters, null, 2)) }
  }
  const main = definition(false)
  const examples = buildExamples(toolName, main.schema)

  const lines: string[] = []
  lines.push(`## ${toolName}`)
  lines.push(`> ${spec.description}`)
  lines.push('')
  lines.push('### 输入')
  lines.push(main.json)
  if (toolName === 'load_toolset') {
    lines.push('', '### 子伙伴输入', definition(true).json)
  }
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
    lines.push(mdCode('text', rendered.content))
    lines.push('')
  })

  return lines.join('\n')
}

const renderSkillPromptExample = (): string => {
  const directory = path.join(ROOT, 'tests/fixtures/skills/weekly-report')
  const parsed = parseSkillMarkdown(fs.readFileSync(path.join(directory, 'SKILL.md'), 'utf8'))
  const skill = {
    name: parsed.name,
    description: parsed.description
  }
  const loaded = { skill, body: parsed.body, resourceBase: directory }
  const ctx = {
    isSubagent: false,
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
      ['load_toolset', 'load_skill'].map((name) => ({
        name,
        description: getToolSpec(name)?.description
      })),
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
    if (toolset.source === 'external') lines.push(`> ${toolset.description}`)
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
