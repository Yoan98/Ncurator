import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import { buildModelToolResultDelivery } from '../../../../src/main/services/ai/human/shared/modelToolResult'
import {
  buildTruncatedToolResultMessage,
  countUnicodeCharacters,
  sliceUnicodeCharacters,
  sliceUnicodeCharactersFromEnd,
  TOOL_RESULT_HEAD_MAX_CHARS,
  TOOL_RESULT_SPILL_MAX_CHARS,
  TOOL_RESULT_TAIL_MAX_CHARS
} from '../../../../src/main/services/ai/human/shared/toolResultPersistence'
import { stripTerminalControlText } from '../../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'

describe('ai unit tool result truncation', () => {
  it('delivers thousands of short lines and spills only above the Unicode budget', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'ncurator-results-'))
    vi.stubEnv('NCURATOR_USER_DATA_PATH', root)
    const ctx = { platform: 'macos', partnerId: 'test', runId: 'run' } as AiRunContext
    const deliver = (output: string) =>
      buildModelToolResultDelivery({
        ctx,
        toolCallId: 'limits',
        args: {},
        result: {
          toolName: 'terminal_run',
          ok: true,
          data: { output, status: 'succeeded', exitCode: 0 }
        }
      })
    try {
      const suffix = '[status: succeeded]\n[exitCode: 0]'
      const shortLines = 'x\n'.repeat(3000)
      const protectedSuffixLength = suffix.length + 1
      expect(await deliver(shortLines)).toEqual({
        ok: true,
        content: shortLines + suffix,
        protectedSuffixLength
      })
      const rows = '😀'.repeat(999) + '\n'
      const exact = rows.repeat(31) + '中'.repeat(999 - suffix.length) + '\n'
      const inline = await deliver(exact)
      expect(inline).toEqual({ ok: true, content: exact + suffix, protectedSuffixLength })
      expect(countUnicodeCharacters(inline.content)).toBe(TOOL_RESULT_SPILL_MAX_CHARS)
      expect(await fs.readdir(root)).toEqual([])

      const spilled = await deliver('a' + exact)
      expect(spilled.ok).toBe(true)
      expect(spilled.protectedSuffixLength).toBe(protectedSuffixLength)
      expect(spilled.content.slice(-protectedSuffixLength)).toBe('\n' + suffix)
      const location = spilled.content.match(/^完整结果：(.+)$/mu)?.[1]
      if (!location) throw new Error('Missing result path')
      expect(await fs.readFile(location, 'utf8')).toBe('a' + exact + suffix)

      // Point the storage root at a regular file to exercise a real filesystem failure.
      vi.stubEnv('NCURATOR_USER_DATA_PATH', location)
      const failure = await deliver('a' + exact)
      expect(failure.ok).toBe(false)
      expect(failure.content).toContain('无法保存工具 terminal_run 的结果')
      expect(failure.content).not.toContain('完整结果：')
    } finally {
      vi.unstubAllEnvs()
      await fs.rm(root, { recursive: true, force: true })
    }
  })

  it('renders a Chinese head/tail spill message with totals', () => {
    const fullContent = 'x'.repeat(TOOL_RESULT_SPILL_MAX_CHARS + 100)
    const message = buildTruncatedToolResultMessage({
      filePath: '/workspace/.ncurator/runtime/toolresult/run-1/abc.txt',
      head: fullContent.slice(0, TOOL_RESULT_HEAD_MAX_CHARS),
      tail: fullContent.slice(-TOOL_RESULT_TAIL_MAX_CHARS),
      totalChars: fullContent.length,
      totalBytes: fullContent.length,
      totalLines: 1
    })
    expect(message).toContain('结果过长，无法完整显示。')
    expect(message).toContain('abc.txt')
    expect(message).toContain('如需更多内容，请使用 file_read 读取。')
    expect(message).not.toContain('MUST')
    expect(message).not.toContain('file_search')
    expect(message).toContain('开头预览：')
    expect(message).toContain('结尾预览：')
    expect(message.indexOf('file_read')).toBeLessThan(message.indexOf('开头预览：'))
  })

  it('returns multiline text rather than a JSON envelope', () => {
    const message = buildTruncatedToolResultMessage({
      filePath: '/workspace/.ncurator/runtime/toolresult/run-1/def.txt',
      head: 'prefix',
      tail: 'suffix',
      totalChars: 200_000,
      totalBytes: 200_000,
      totalLines: 20
    })
    expect(() => JSON.parse(message)).toThrow()
    expect(message.split('\n').length).toBeGreaterThanOrEqual(8)
  })

  it('counts and slices Unicode characters without splitting surrogate pairs', () => {
    const content = `${'x'.repeat(TOOL_RESULT_HEAD_MAX_CHARS - 1)}😀tail`
    const head = sliceUnicodeCharacters(content, TOOL_RESULT_HEAD_MAX_CHARS)
    expect(countUnicodeCharacters(content)).toBe(TOOL_RESULT_HEAD_MAX_CHARS + 4)
    expect(countUnicodeCharacters(head)).toBe(TOOL_RESULT_HEAD_MAX_CHARS)
    expect(head.endsWith('😀')).toBe(true)
    expect(head).not.toContain('�')
    expect(sliceUnicodeCharactersFromEnd(content, 4)).toBe('tail')
  })
})

describe('ai unit terminal control text', () => {
  it('collapses carriage-return overwritten progress lines', () => {
    const raw = 'downloading 10%\rdownloading 50%\rdownloading 100%\n'
    expect(stripTerminalControlText(raw)).toBe('downloading 100%\n')
  })

  it('keeps normal multi-line output unchanged', () => {
    const raw = 'line one\nline two\n'
    expect(stripTerminalControlText(raw)).toBe('line one\nline two\n')
  })

  it('collapses progress segments within a line even without trailing newline', () => {
    const raw = '10%\r20%\r30%'
    expect(stripTerminalControlText(raw)).toBe('30%')
  })
})
