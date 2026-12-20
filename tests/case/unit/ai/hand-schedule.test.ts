import { describe, it, expect } from 'vitest'
import {
  handBatches,
  runHandBatches,
  type HandCall
} from '../../../../src/main/services/ai/human/node/handNode/schedule'
import { ALL_TOOL_SPECS, getToolSpec } from '../../../../src/main/services/ai/human/tools/registry'

const call = (toolName: string, terminalId = ''): HandCall => ({
  toolName,
  toolCallId: toolName + terminalId,
  args: { terminalId }
})

describe('hand tool scheduling', () => {
  it('opts in explicitly and treats writes, control and unknown calls as barriers', () => {
    expect(
      ALL_TOOL_SPECS.filter((s) => getToolSpec(s.name)?.supportsParallel)
        .map((s) => s.name)
        .sort()
    ).toEqual([
      'file_read',
      'file_search',
      'kb_list_documents',
      'kb_search',
      'read_image',
      'terminal_read',
      'terminal_run'
    ])
    const names = [
      'file_read',
      'terminal_run',
      'file_edit',
      'file_edit',
      'kb_search',
      'read_image',
      'unknown',
      'terminal_stop'
    ]
    expect([...handBatches(names.map((name) => call(name)))].map((group) => group.length)).toEqual([
      2, 1, 1, 2, 1, 1
    ])
  })

  it('serializes reads from one terminal and bounds a burst of launches', () => {
    const reads = ['a', 'b', 'a'].map((id) => call('terminal_read', id))
    expect([...handBatches(reads)].map((group) => group.length)).toEqual([2, 1])
    const launches = Array.from({ length: 11 }, () => call('terminal_run'))
    expect([...handBatches(launches)].map((group) => group.length)).toEqual([5, 5, 1])
  })

  it('overlaps calls, drains before an exclusive write and returns results in input order', async () => {
    const trace: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = runHandBatches(
      ['file_read', 'kb_search', 'file_edit', 'terminal_run'].map((name) => call(name)),
      async ({ toolName }) => {
        trace.push(toolName)
        if (toolName === 'file_read') await gate
        return { toolName, ok: toolName !== 'kb_search' }
      },
      () => {}
    )
    expect(trace).toEqual(['file_read', 'kb_search'])
    release()
    const results = await pending
    expect(trace).toEqual(['file_read', 'kb_search', 'file_edit', 'terminal_run'])
    expect(results.map((x) => x.toolName)).toEqual(trace)
    expect(results.map((x) => x.ok)).toEqual([true, false, true, true])
  })

  it('drains started peers on interruption and skips later writes', async () => {
    let done = false
    let cancelled = false
    await expect(
      runHandBatches(
        [call('file_read'), call('file_search'), call('file_edit')],
        async ({ toolName }) => {
          if (toolName === 'file_read') {
            cancelled = true
            throw new Error('aborted')
          }
          if (toolName === 'file_edit') throw new Error('unexpected write')
          await Promise.resolve()
          done = true
        },
        () => {
          if (cancelled) throw new Error('cancelled')
        }
      )
    ).rejects.toThrow('cancelled')
    expect(done).toBe(true)
  })
})
