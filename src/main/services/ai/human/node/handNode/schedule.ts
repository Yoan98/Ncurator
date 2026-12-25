import type { JsonObject } from '../../../../../../shared/types'
import { getToolSpec } from '../../tools/registry'
import { HUMAN_MAX_PARALLEL_TOOL_CALLS } from '../../constants'
import { TERMINAL_MAX_CONCURRENT_SESSIONS } from '../../tools/terminal/terminalConstants'
import { readStringArg } from '../../tools/utils/toolSpecUtils'

export type HandCall = {
  toolCallId: string
  toolName: string
  args: JsonObject
}

// Never reorder across an exclusive call or two reads of the same terminal cursor.
export function* handBatches(calls: HandCall[]): Generator<HandCall[]> {
  let batch: HandCall[] = []
  const readers = new Set<string>()
  let launches = 0
  for (const call of calls) {
    const parallel = getToolSpec(call.toolName)?.supportsParallel === true
    const terminal =
      call.toolName === 'terminal_write_stdin' ? readStringArg(call.args, 'terminalId') : undefined
    if (
      batch.length &&
      (!parallel ||
        (terminal && readers.has(terminal)) ||
        batch.length >= HUMAN_MAX_PARALLEL_TOOL_CALLS ||
        (call.toolName === 'terminal_run' && launches >= TERMINAL_MAX_CONCURRENT_SESSIONS))
    ) {
      yield batch
      batch = []
      readers.clear()
      launches = 0
    }
    if (!parallel) {
      yield [call]
      continue
    }
    if (terminal) readers.add(terminal)
    if (call.toolName === 'terminal_run') launches++
    batch.push(call)
  }
  if (batch.length) yield batch
}

export async function runHandBatches<T>(
  calls: HandCall[],
  execute: (call: HandCall, batch: number, size: number) => Promise<T>,
  checkCancelled: () => void
): Promise<T[]> {
  const results: T[] = []
  let index = 0
  for (const batch of handBatches(calls)) {
    checkCancelled()
    index++
    // A normal tool failure is a result. Drain siblings before propagating cancellation
    // or a runtime exception so the run cannot release resources while still in use.
    const settled = await Promise.allSettled(
      batch.map(async (call) => execute(call, index, batch.length))
    )
    checkCancelled()
    for (const result of settled) {
      if (result.status === 'rejected') throw result.reason
      results.push(result.value)
    }
  }
  return results
}
