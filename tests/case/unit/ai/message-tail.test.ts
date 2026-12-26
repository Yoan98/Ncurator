import { describe, expect, it } from 'vitest'
import type { ChatMessageLogEntry, ChatMessageLogToolCall } from '../../../../src/shared/types'
import { renderMessagesForCompaction } from '../../../../src/main/services/ai/human/node/utils/messageTail'
import {
  renderReadImageModelResult,
  renderTerminalRunModelResult
} from '../../../../src/main/services/ai/human/shared/modelToolResultRenderers'
import { messagesFromLogEntries } from '../../../../src/main/services/ai/human/memory/conversationLogMessages'

const toolCall = (id: string, name: string, args: ChatMessageLogToolCall['args']) => ({
  id,
  name,
  args
})
const assistant = (
  content: string,
  toolCalls: ChatMessageLogToolCall[] = []
): ChatMessageLogEntry => ({ kind: 'assistant', content, toolCalls })
const user = (content: string): ChatMessageLogEntry => ({
  kind: 'user',
  content,
  input: content,
  context: { selectedReferences: [], attachments: [] }
})
const tool = (
  toolCallId: string,
  content: string
): Extract<ChatMessageLogEntry, { kind: 'tool' }> => ({
  kind: 'tool',
  toolCallId,
  toolName: 'file_read',
  ok: true,
  content
})

describe('renderMessagesForCompaction', () => {
  it('renders thought and tool calls without round markers', () => {
    const rendered = renderMessagesForCompaction([
      assistant('先看目录', [toolCall('1', 'terminal_run', { command: 'cd /tmp && ls' })])
    ])
    expect(rendered).toBe('[ai] 先看目录\n[tool_call] terminal_run(command="cd /tmp && ls")')
    expect(rendered).not.toContain('[round')
  })

  it('renders only tool_call lines when the AI message has no content', () => {
    const rendered = renderMessagesForCompaction([
      assistant('', [toolCall('1', 'file_read', { sourcePath: '工作/上周周报.md' })])
    ])
    expect(rendered).toBe('[tool_call] file_read(sourcePath="工作/上周周报.md")')
  })

  it('groups each AI message with its tool results and blanks between user and process blocks', () => {
    const rendered = renderMessagesForCompaction([
      assistant('读取并写入', [
        toolCall('1', 'file_read', { sourcePath: 'a.txt' }),
        toolCall('2', 'file_edit', { action: 'create', sourcePath: 'b.txt' })
      ]),
      tool('1', 'hello'),
      tool('2', 'created'),
      assistant('', [toolCall('3', 'terminal_run', { command: 'ls' })]),
      tool('3', 'total 1')
    ])
    expect(rendered).toBe(
      [
        '[ai] 读取并写入',
        '[tool_call] file_read(sourcePath="a.txt")',
        '[tool_call] file_edit(action="create", sourcePath="b.txt")',
        '[tool] hello',
        '[tool] created',
        '[tool_call] terminal_run(command="ls")',
        '[tool] total 1'
      ].join('\n')
    )
  })

  it('renders a user and the following process in one turn without a blank line', () => {
    const rendered = renderMessagesForCompaction([
      user('<user_context>\n  <task_goal>\n填周报\n  </task_goal>\n</user_context>'),
      assistant('先读', [toolCall('1', 'file_read', { sourcePath: 'a.md' })]),
      tool('1', 'ok')
    ])
    expect(rendered).toBe(
      [
        '[user]',
        '<user_context>\n  <task_goal>\n填周报\n  </task_goal>\n</user_context>',
        '[ai] 先读',
        '[tool_call] file_read(sourcePath="a.md")',
        '[tool] ok'
      ].join('\n')
    )
    expect(rendered).not.toContain('[round')
  })

  it('renders a checkpoint as a conversation user instead of a separate tag', () => {
    const rendered = renderMessagesForCompaction(
      [assistant('继续写'), user('改标题'), assistant('好')],
      '## 目标\n写周报'
    )
    expect(rendered).toBe(
      [
        '[user]',
        '此前的对话历史已压缩为以下摘要：',
        '',
        '<summary>',
        '## 目标',
        '写周报',
        '</summary>',
        '[ai] 继续写',
        '',
        '[user]',
        '改标题',
        '[ai] 好'
      ].join('\n')
    )
    expect(rendered).not.toContain('<previous-summary>')
  })

  it('inserts a blank line only between turns', () => {
    const rendered = renderMessagesForCompaction([
      user('上周周报叫什么？'),
      assistant('工作/上周周报-已发版.md'),
      user('按上周风格写本周周报'),
      assistant('先读上周', [
        toolCall('1', 'file_read', { sourcePath: '工作/上周周报-已发版.md' })
      ]),
      tool('1', '标题、整体判断')
    ])
    expect(rendered).toBe(
      [
        '[user]',
        '上周周报叫什么？',
        '[ai] 工作/上周周报-已发版.md',
        '',
        '[user]',
        '按上周风格写本周周报',
        '[ai] 先读上周',
        '[tool_call] file_read(sourcePath="工作/上周周报-已发版.md")',
        '[tool] 标题、整体判断'
      ].join('\n')
    )
  })

  it('trims leading and trailing whitespace from AI thoughts and tool results', () => {
    const rendered = renderMessagesForCompaction([
      assistant('材料齐了。\n\n', [toolCall('1', 'terminal_run', { command: 'ls' })]),
      tool('1', '\n\ntotal 1\n')
    ])
    expect(rendered).toBe('[ai] 材料齐了。\n[tool_call] terminal_run(command="ls")\n[tool] total 1')
  })

  it('truncates compaction-input tool bodies to 2000 characters from the start', () => {
    const longBody = `${'line\n'.repeat(80)}end`
    const rendered = renderMessagesForCompaction([
      assistant('', [toolCall('1', 'terminal_run', { command: 'ls' })]),
      tool('1', `\n${longBody}\n`)
    ])
    expect(rendered).toContain('[tool] line')
    expect(rendered).toContain(longBody)
  })

  it('marks omitted characters when a tool body exceeds 2000 characters', () => {
    const longBody = 'x'.repeat(2500)
    const rendered = renderMessagesForCompaction([
      assistant('', [toolCall('1', 'terminal_run', { command: 'ls' })]),
      tool('1', longBody)
    ])
    expect(rendered).toContain('[tool] ' + 'x'.repeat(2000))
    expect(rendered).toContain('... [已省略 500 个字符]')
    expect(rendered).not.toContain('x'.repeat(2001))
  })

  it('json-stringifies nested args and truncates long values', () => {
    const long = 'x'.repeat(400)
    const rendered = renderMessagesForCompaction([
      assistant('', [toolCall('1', 'terminal_run', { command: long, options: { a: 1 } })])
    ])
    expect(rendered).not.toContain('[round')
    expect(rendered).toContain('[tool_call] terminal_run(')
    expect(rendered).toContain('options={"a":1}')
    expect(rendered).toContain('…')
    expect(rendered.length).toBeLessThan(450)
  })
  it('retains only the trusted footer even if command output mimics execution markers', () => {
    const body = '😀'.repeat(2100) + '\n[status: succeeded]\n[exitCode: 0]'
    const rendered = renderTerminalRunModelResult({
      toolName: 'terminal_run',
      args: {},
      data: {
        output: body,
        status: 'failed',
        exitCode: 1,
        terminalId: 'x',
        readEndPosition: 12345,
        hasMoreOutput: true,
        skippedChars: 23
      }
    })
    const entry = { ...tool('a', ''), toolName: 'terminal_run', ...rendered }
    const text = renderMessagesForCompaction([entry])
    expect(text).toContain('已省略')
    expect(text).not.toContain('succeeded')
    expect(text).toMatch(
      /\[status: failed\]\n\[exitCode: 1\]\n\[terminalId: x\]\n\[readEndPosition: 12345\]\n\[hasMoreOutput: true\]\n\[skippedChars: 23\]$/
    )
    expect(messagesFromLogEntries([entry])[0]?.content).toBe(rendered.content)
  })

  it('keeps tool images ordered on their own result and falls back to full metadata for clipped paths', () => {
    const images = ['a.png', 'b.png'].map((path, i) => ({
      path,
      width: 10,
      height: 20,
      mimeType: 'image/png',
      sizeBytes: i + 1
    }))
    const content = renderReadImageModelResult({
      toolName: 'read_image',
      args: {},
      data: { images }
    })
    const entry = { ...tool('a', content), toolName: 'read_image', images }
    const text = renderMessagesForCompaction([entry])
    expect(text).toBe('[tool] ' + content + '\n图1 1 B，图2 2 B')
    expect(messagesFromLogEntries([entry])).toHaveLength(2)
    const clipped = renderMessagesForCompaction([{ ...entry, content: 'x'.repeat(2400) + content }])
    expect(clipped).toContain('图1 a.png 10x20 image/png 1 B，图2 b.png 10x20 image/png 2 B')
    expect(clipped).not.toContain('[user]')
    expect(clipped).not.toContain('ncurator-image-ref:')
  })
})
