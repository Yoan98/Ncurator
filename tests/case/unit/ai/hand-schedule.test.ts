import { describe, it, expect } from 'vitest'
import {
  handBatches,
  runHandBatches,
  type HandCall
} from '../../../../src/main/services/ai/human/node/handNode/schedule'
import { HUMAN_MAX_PARALLEL_TOOL_CALLS } from '../../../../src/main/services/ai/human/constants'
import { TERMINAL_MAX_CONCURRENT_SESSIONS } from '../../../../src/main/services/ai/human/tools/terminal/terminalConstants'
import { TOOL_SPECS, getToolSpec } from '../../../../src/main/services/ai/human/tools/registry'

const call = (toolName: string, terminalId = ''): HandCall => ({
  toolName,
  toolCallId: toolName + terminalId,
  args: { terminalId }
})

describe('hand tool scheduling', () => {
  it('opts in explicitly and treats writes, control and unknown calls as barriers', () => {
    expect(
      Object.keys(TOOL_SPECS)
        .filter((name) => getToolSpec(name)?.supportsParallel)
        .sort()
    ).toEqual([
      'kb_list_documents',
      'kb_search',
      'read_image',
      'terminal_run',
      'terminal_write_stdin'
    ])
    const names = [
      'kb_list_documents',
      'terminal_run',
      'file_edit',
      'file_edit',
      'kb_search',
      'read_image',
      'unknown',
      'terminal_write_stdin'
    ]
    expect([...handBatches(names.map((name) => call(name)))].map((group) => group.length)).toEqual([
      2, 1, 1, 2, 1, 1
    ])
  })

  it('serializes reads from one terminal and bounds a burst of launches', () => {
    const reads = ['a', 'b', 'a'].map((id) => call('terminal_write_stdin', id))
    expect([...handBatches(reads)].map((group) => group.length)).toEqual([2, 1])
    const launches = Array.from({ length: 11 }, () => call('terminal_run'))
    expect([...handBatches(launches)].map((group) => group.length)).toEqual([5, 5, 1])
  })

  it('bounds general parallel calls at 10 and terminal launches at 5, keeping the rest', () => {
    expect(HUMAN_MAX_PARALLEL_TOOL_CALLS).toBe(10)
    expect(TERMINAL_MAX_CONCURRENT_SESSIONS).toBe(5)
    const bursts = [10, 11, 15, 21].map((count) =>
      [...handBatches(Array.from({ length: count }, () => call('terminal_run')))].map(
        (group) => group.length
      )
    )
    expect(bursts).toEqual([
      [5, 5],
      [5, 5, 1],
      [5, 5, 5],
      [5, 5, 5, 5, 1]
    ])
    const mixedLaunches = Array.from({ length: 6 }, () => [
      call('terminal_run'),
      call('kb_list_documents')
    ]).flat()
    expect([...handBatches(mixedLaunches)].map((group) => group.length)).toEqual([10, 2])
    const mixed = [
      ...Array.from({ length: 12 }, () => call('kb_list_documents')),
      call('file_edit'),
      ...Array.from({ length: 3 }, () => call('kb_search'))
    ]
    expect([...handBatches(mixed)].map((group) => group.length)).toEqual([10, 2, 1, 3])
  })

  it('overlaps calls, drains before an exclusive write and returns results in input order', async () => {
    const trace: string[] = []
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const pending = runHandBatches(
      ['kb_list_documents', 'kb_search', 'file_edit', 'terminal_run'].map((name) => call(name)),
      async ({ toolName }) => {
        trace.push(toolName)
        if (toolName === 'kb_list_documents') await gate
        return { toolName, ok: toolName !== 'kb_search' }
      },
      () => {}
    )
    expect(trace).toEqual(['kb_list_documents', 'kb_search'])
    release()
    const results = await pending
    expect(trace).toEqual(['kb_list_documents', 'kb_search', 'file_edit', 'terminal_run'])
    expect(results.map((x) => x.toolName)).toEqual(trace)
    expect(results.map((x) => x.ok)).toEqual([true, false, true, true])
  })

  it('runs 15 parallel calls with peak concurrency 10 and returns every result in input order', async () => {
    let active = 0
    let peak = 0
    let releaseAll!: () => void
    const gate = new Promise<void>((resolve) => {
      releaseAll = resolve
    })
    const started: string[] = []
    const calls = Array.from({ length: 15 }, (_, index) => ({
      toolName: 'kb_list_documents',
      toolCallId: `read-${String(index).padStart(2, '0')}`,
      args: { sourcePath: `/tmp/${index}.txt` }
    }))
    const pending = runHandBatches(
      calls,
      async (call) => {
        active += 1
        peak = Math.max(peak, active)
        started.push(call.toolCallId)
        try {
          await gate
          return { id: call.toolCallId, ok: true }
        } finally {
          active -= 1
        }
      },
      () => {}
    )
    // Let the first batch settle on the gate before releasing it.
    await new Promise<void>((resolve) => setTimeout(resolve, 30))
    expect(peak).toBe(10)
    expect(started).toHaveLength(10)
    expect(started).toEqual(calls.slice(0, 10).map((call) => call.toolCallId))
    releaseAll()
    const results = await pending
    expect(peak).toBe(10)
    expect(started).toEqual(calls.map((call) => call.toolCallId))
    expect(results).toEqual(calls.map((call) => ({ id: call.toolCallId, ok: true })))
  })

  it('drains started peers on interruption and skips later writes', async () => {
    let done = false
    let cancelled = false
    await expect(
      runHandBatches(
        [call('kb_list_documents'), call('kb_search'), call('file_edit')],
        async ({ toolName }) => {
          if (toolName === 'kb_list_documents') {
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
