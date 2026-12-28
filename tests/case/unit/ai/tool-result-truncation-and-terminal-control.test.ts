import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { describe, expect, it, vi } from 'vitest'
import type { AiRunContext } from '../../../../src/main/services/ai/types'
import { buildModelToolResultDelivery } from '../../../../src/main/services/ai/human/shared/modelToolResult'
import {
  estimateTextTokens,
  truncateMiddle
} from '../../../../src/main/services/ai/human/utils/tokenEstimate'
import { stripTerminalControlText } from '../../../../src/main/services/ai/human/tools/terminal/TerminalSessionManager'

describe('ai unit tool result truncation', () => {
  it('delivers thousands of short lines and spills only above the token budget', async () => {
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
      expect(await deliver(shortLines)).toEqual({
        ok: true,
        content: shortLines + suffix
      })

      const longLine = 'x'.repeat(1595) + 'NC-1234567890'
      expect((await deliver(longLine)).content).toBe(longLine + '\n' + suffix)
      const huge = await deliver('a'.repeat(40000))
      expect(huge.content).toContain(suffix)
      expect(huge.content).not.toContain('完整结果')
      expect(await fs.readdir(root)).toEqual([])
      const list = async (name: string) =>
        buildModelToolResultDelivery({
          ctx,
          toolCallId: 'spill',
          args: {},
          result: { toolName: 'skill_list', ok: true, data: [{ name, enabled: true }] }
        })
      const overhead = Buffer.byteLength((await list('x')).content) - 1
      const exact = 'a'.repeat(40000 - overhead)
      expect(estimateTextTokens((await list(exact)).content)).toBe(10000)
      expect(await fs.readdir(root)).toEqual([])
      const long = 'start' + '中😀'.repeat(6000) + 'end'
      const result = await list(long)
      const file = result.content.match(/完整结果：(.+)/)?.[1]
      expect(file).toBeTruthy()
      expect(await fs.readFile(file!, 'utf8')).toContain(long)
      const [next, other] = await Promise.all([list(long + '-B'), list(long + '-C')])
      const files = [result, next, other].map((item) => item.content.match(/完整结果：(.+)/)?.[1])
      expect(new Set(files).size).toBe(3)
      expect(await fs.readFile(files[0]!, 'utf8')).not.toContain(long + '-B')
      expect(await fs.readFile(files[1]!, 'utf8')).toContain(long + '-B')
      expect(await fs.readFile(files[2]!, 'utf8')).toContain(long + '-C')
      expect(result.content).toContain('start')
      expect(result.content).toContain('end')
      expect(result.content).toContain('中间内容已省略')
      expect(result.content).not.toContain('�')
      expect(estimateTextTokens(result.content)).toBeLessThanOrEqual(10000)
    } finally {
      vi.unstubAllEnvs()
      await fs.rm(root, { recursive: true, force: true })
    }
  })
  it('does not split multibyte characters at either cut', () => {
    for (let n = 1; n < 100; n++) {
      const page = truncateMiddle('😀中'.repeat(200), n)
      expect(page).not.toContain('�')
      expect(estimateTextTokens(page)).toBeLessThanOrEqual(n)
    }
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
