import fs from 'node:fs/promises'
import path from 'node:path'
import {
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  TextRun,
  Table,
  TableCell,
  TableRow,
  UnderlineType,
  WidthType
} from 'docx'
import { buildKbCapabilityTools } from '../../../src/main/services/ai/human/tools/kb/retrievalTools'
import { buildTerminalCapabilityTools } from '../../../src/main/services/ai/human/tools/terminal/terminalTools'
import { TerminalSessionManager } from '../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'
import { buildTextFileCapabilityTools } from '../../../src/main/services/ai/human/tools/textFile'
import { agentControlToolFamily } from '../../../src/main/services/ai/human/tools/agentControl'
import { scheduledTasksToolFamily } from '../../../src/main/services/ai/human/tools/scheduledTasks'
import { skillManagementToolFamily } from '../../../src/main/services/ai/human/tools/skillManagement'
import { browserToolFamily } from '../../../src/main/services/ai/human/tools/browser'
import { webToolFamily } from '../../../src/main/services/ai/human/tools/web'
import { createHumanRuntimeCache } from '../../../src/main/services/ai/human/node/utils/runtimeCache'
import type { JsonObject, JsonValue } from '../../../src/shared/types'
import type { BackendTestRuntime, CreateAiRunContextInput } from './test-types'

type ToolArgs = JsonObject
type ToolOutput = JsonValue
type ToolLike = {
  name: string
  invoke: (input: ToolArgs) => Promise<ToolOutput>
}

type CapturedToolActivity = {
  actionType: string
  status: 'started' | 'completed' | 'failed'
  summary: string
}

type TerminalToolHarnessOptions = {
  yieldMs?: number
  retainedScrollbackChars?: number
  readMaxTokens?: number
  maxConcurrentSessions?: number
  maxSessionsPerChat?: number
}

const createToolInvoker = (tools: readonly ToolLike[]) => {
  const toolMap = new Map(tools.map((tool) => [tool.name, tool] as const))

  return {
    async invoke<TResult extends ToolOutput>(name: string, args: ToolArgs): Promise<TResult> {
      const tool = toolMap.get(name)
      if (!tool) {
        throw new Error(`tool not found: ${name}`)
      }
      return (await tool.invoke(args)) as TResult
    }
  }
}

/** Keep AiRunContext.runId aligned with the harness/worker session key. */
const createAlignedAiRunContext = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput = {}
) =>
  runtime.createAiRunContext({
    ...contextInput,
    runId: contextInput.runId || runtime.runId
  })

export const createTerminalToolHarness = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput = {},
  options: TerminalToolHarnessOptions = {}
) => {
  const ctx = createAlignedAiRunContext(runtime, contextInput)
  const cache = createHumanRuntimeCache()
  const activities: CapturedToolActivity[] = []
  const sessionManager = new TerminalSessionManager({
    yieldMs: Math.max(50, Number(options.yieldMs || 3000)),
    retainedScrollbackChars: Math.max(1024, Number(options.retainedScrollbackChars || 120_000)),
    readMaxTokens: options.readMaxTokens,
    maxConcurrentSessions: options.maxConcurrentSessions,
    maxSessionsPerChat: options.maxSessionsPerChat
  })
  const built = buildTerminalCapabilityTools({
    ctx,
    cache,
    runId: runtime.runId,
    taskId: runtime.taskId,
    partnerId: contextInput.partnerId || contextInput.sessionId || 'test-partner',
    defaultDirectory: runtime.workspaceRoot,
    workspaceId: ctx.workspace?.workspaceId || 'test-workspace',
    sessionManager,
    emitActivity: (activity) => {
      activities.push(activity)
    }
  })

  return {
    ...createToolInvoker(built.tools as readonly ToolLike[]),
    ctx,
    state: built.state,
    activities,
    sessionManager,
    async release(): Promise<void> {
      await sessionManager.dispose()
    }
  }
}

export const createTextFileToolHarness = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput = {}
) => {
  const ctx = createAlignedAiRunContext(runtime, contextInput)
  const cache = createHumanRuntimeCache()
  const activities: CapturedToolActivity[] = []
  const built = buildTextFileCapabilityTools({
    ctx,
    cache,
    runId: runtime.runId,
    partnerId: contextInput.partnerId || contextInput.sessionId || 'test-partner',
    taskId: runtime.taskId,
    workspaceRootPath: runtime.workspaceRoot,
    emitActivity: (activity) => {
      activities.push(activity)
    }
  })

  return {
    ...createToolInvoker(built.tools as readonly ToolLike[]),
    ctx,
    activities
  }
}

export const createRetrievalToolHarness = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput = {}
) => {
  const ctx = createAlignedAiRunContext(runtime, contextInput)

  return {
    ...createToolInvoker(
      buildKbCapabilityTools({
        ctx,
        runId: runtime.runId,
        taskId: runtime.taskId
      }) as readonly ToolLike[]
    ),
    ctx
  }
}

export const createWebToolHarness = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput = {}
) => {
  const ctx = createAlignedAiRunContext(runtime, contextInput)
  const cache = createHumanRuntimeCache()

  return {
    ...createToolInvoker(
      [webToolFamily, browserToolFamily].flatMap((f) =>
        f.buildTools({
          ctx,
          cache,
          runId: runtime.runId,
          partnerId: contextInput.partnerId || contextInput.sessionId || 'test-partner',
          taskId: runtime.taskId
        })
      ) as readonly ToolLike[]
    ),
    ctx
  }
}

export const createAgentControlToolHarness = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput = {}
) => {
  const ctx = createAlignedAiRunContext(runtime, contextInput)
  const cache = createHumanRuntimeCache()
  return {
    ...createToolInvoker(
      agentControlToolFamily.buildTools({
        ctx,
        cache,
        runId: runtime.runId,
        partnerId: contextInput.partnerId || contextInput.sessionId || 'test-partner',
        taskId: runtime.taskId
      }) as readonly ToolLike[]
    ),
    ctx
  }
}

export const createScheduledTaskToolHarness = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput
) => {
  const ctx = createAlignedAiRunContext(runtime, contextInput)
  const cache = createHumanRuntimeCache()
  return {
    ...createToolInvoker(
      scheduledTasksToolFamily.buildTools({
        ctx,
        cache,
        runId: runtime.runId,
        partnerId: contextInput.partnerId || contextInput.sessionId || 'test-partner',
        taskId: runtime.taskId
      }) as readonly ToolLike[]
    ),
    ctx
  }
}

export const createSkillConfigToolHarness = (
  runtime: BackendTestRuntime,
  contextInput: CreateAiRunContextInput
) => {
  const ctx = createAlignedAiRunContext(runtime, contextInput)
  const tools = [
    ...skillManagementToolFamily.buildTools({
      ctx,
      cache: createHumanRuntimeCache(),
      runId: ctx.runId,
      partnerId: ctx.partnerId,
      taskId: runtime.taskId
    })
  ]
  return { ...createToolInvoker(tools as readonly ToolLike[]), ctx }
}

type TestDocxHeadingLevel = 1 | 2 | 3

type TestDocxRun = {
  text: string
  bold?: boolean
  italic?: boolean
  underline?: boolean
  color?: string
}

type TestDocxParagraph = {
  style?: string
  runs: TestDocxRun[]
}

type TestDocxCell = {
  paragraphs: TestDocxParagraph[]
}

export type TestDocxBlock =
  | {
      type: 'heading'
      text: string
      level?: TestDocxHeadingLevel
    }
  | {
      type: 'paragraph'
      text: string
    }
  | {
      type: 'table'
      rows: string[][]
    }

const toHeadingLevel = (level: TestDocxHeadingLevel | undefined) => {
  if (level === 2) return HeadingLevel.HEADING_2
  if (level === 3) return HeadingLevel.HEADING_3
  return HeadingLevel.HEADING_1
}

export type RichTestDocxBlock =
  | {
      type: 'heading'
      level?: TestDocxHeadingLevel
      paragraph: TestDocxParagraph
    }
  | {
      type: 'paragraph'
      paragraph: TestDocxParagraph
    }
  | {
      type: 'table'
      rows: TestDocxCell[][]
    }

const createTextRun = (run: TestDocxRun): TextRun =>
  new TextRun({
    text: run.text,
    bold: run.bold,
    italics: run.italic,
    underline: run.underline ? { type: UnderlineType.SINGLE } : undefined,
    color: run.color
  })

const createParagraph = (
  paragraph: TestDocxParagraph,
  heading?: ReturnType<typeof toHeadingLevel>
): Paragraph =>
  new Paragraph({
    heading,
    style: paragraph.style,
    children: paragraph.runs.map((run) => createTextRun(run))
  })

const toRichParagraph = (text: string): TestDocxParagraph => ({
  runs: [{ text }]
})

const toRichBlock = (block: TestDocxBlock): RichTestDocxBlock => {
  if (block.type === 'heading') {
    return {
      type: 'heading',
      level: block.level,
      paragraph: toRichParagraph(block.text)
    }
  }

  if (block.type === 'paragraph') {
    return {
      type: 'paragraph',
      paragraph: toRichParagraph(block.text)
    }
  }

  return {
    type: 'table',
    rows: block.rows.map((row) =>
      row.map((cellText) => ({
        paragraphs: [toRichParagraph(cellText)]
      }))
    )
  }
}

export const writeRichTestDocxFile = async (
  workspaceRoot: string,
  relativePath: string,
  blocks: readonly RichTestDocxBlock[]
): Promise<string> => {
  const filePath = path.join(workspaceRoot, relativePath)
  const children = blocks.map((block) => {
    if (block.type === 'heading') {
      return createParagraph(block.paragraph, toHeadingLevel(block.level))
    }

    if (block.type === 'paragraph') {
      return createParagraph(block.paragraph)
    }

    return new Table({
      width: {
        size: 100,
        type: WidthType.PERCENTAGE
      },
      rows: block.rows.map((row) => {
        return new TableRow({
          children: row.map((cell) => {
            return new TableCell({
              children: cell.paragraphs.map((paragraph) => createParagraph(paragraph))
            })
          })
        })
      })
    })
  })

  const document = new Document({
    sections: [
      {
        children
      }
    ]
  })

  const buffer = await Packer.toBuffer(document)
  await fs.mkdir(path.dirname(filePath), { recursive: true })
  await fs.writeFile(filePath, buffer)
  return filePath
}

export const writeTestDocxFile = async (
  workspaceRoot: string,
  relativePath: string,
  blocks: readonly TestDocxBlock[]
): Promise<string> => {
  return await writeRichTestDocxFile(
    workspaceRoot,
    relativePath,
    blocks.map((block) => toRichBlock(block))
  )
}

export function textReadCommand(file: string, first?: number, last = first): string {
  const quoted = "'" + file.replaceAll("'", process.platform === 'win32' ? "''" : "'\\''") + "'"
  if (process.platform === 'win32')
    return (
      'Get-Content -Encoding UTF8 -LiteralPath ' +
      quoted +
      (first ? ` | Select-Object -Skip ${first - 1} -First ${last! - first + 1}` : ' -Raw')
    )
  return first ? `sed -n '${first},${last}p' ${quoted}` : `cat ${quoted}`
}
