import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { resolveRuntimeToolName } from '../../../shared/runtimeCapabilities'
import type { AiLlmUsage } from '../../../shared/types'
import type { AiRunStartPayload, AiRunState } from '../ai/types'
import { appendDiagnosticLine } from './appendDiagnosticLine'

export type ToolLogStatus = 'completed' | 'running' | 'cancelled' | 'interrupted' | 'failed'

const activeRun = new AsyncLocalStorage<AiPerformanceLog>()
export const currentAiLog = (): AiPerformanceLog | undefined => activeRun.getStore()

// Never serialize request objects, provider metadata, tool arguments or exception messages.
const modelLabel = (value?: string): string | undefined =>
  value &&
  /^[\p{L}\d][\p{L}\d ._()+-]{0,79}$/u.test(value) &&
  !/^(sk-|bearer |api[_ -]?key)/i.test(value)
    ? value
    : undefined

function reasoningTokens(usage?: AiLlmUsage): number | undefined {
  const raw = usage?.rawUsage
  if (!raw) return
  const details =
    raw.completion_tokens_details ?? raw.output_tokens_details ?? raw.output_token_details
  const tokens =
    details && typeof details === 'object' && !Array.isArray(details)
      ? (details.reasoning_tokens ?? details.reasoning)
      : raw.reasoning_tokens
  return typeof tokens === 'number' ? tokens : undefined
}

export class AiPerformanceLog {
  private static file?: string
  static configure(userData?: string): void {
    this.file = userData ? path.join(userData, 'logs', 'ai.log') : undefined
  }

  static async run(
    payload: Pick<AiRunStartPayload, 'runId' | 'mainModel' | 'subagentId'>,
    execute: () => Promise<AiRunState>
  ): Promise<AiRunState> {
    if (!this.file) return execute()
    const log = new AiPerformanceLog(
      this.file,
      /^[a-f0-9-]{36}$/i.test(payload.runId) ? payload.runId : randomUUID()
    )
    const started = Date.now()
    const model = payload.mainModel
    log.write('run_start', {
      model: modelLabel(model?.modelName),
      effort: modelLabel(model?.effort),
      subagent: Boolean(payload.subagentId)
    })
    let status: AiRunState['status'] = 'failed'
    try {
      const result = await activeRun.run(log, execute)
      status = result.status
      return result
    } finally {
      log.write('run_end', { status, durationMs: Date.now() - started, ...log.totals })
    }
  }

  private readonly controls = new Map<string, number>()
  private round = 0
  private readonly totals = {
    llmCalls: 0,
    llmMs: 0,
    retries: 0,
    retryWaitMs: 0,
    tools: 0,
    failedTools: 0,
    toolMs: 0,
    compactions: 0,
    compactionMs: 0
  }
  private constructor(
    private readonly file: string,
    private readonly runId: string
  ) {}

  private write(
    event: string,
    fields: Record<string, string | number | boolean | undefined>
  ): void {
    appendDiagnosticLine(
      this.file,
      JSON.stringify({
        time: new Date().toISOString(),
        runId: this.runId,
        round: this.round,
        event,
        ...fields
      }) + '\n',
      5 * 1024 * 1024
    )
  }

  llm(input: {
    caller: string
    model: string
    durationMs: number
    firstDeltaMs?: number
    retries: number
    retryWaitMs: number
    ok: boolean
    usage?: AiLlmUsage
  }): void {
    const { caller, durationMs, firstDeltaMs, retries, retryWaitMs, ok, usage } = input
    if (caller === 'human.brain') this.round++
    this.totals.llmCalls++
    this.totals.llmMs += durationMs
    this.totals.retries += retries
    this.totals.retryWaitMs += retryWaitMs
    this.write('llm', {
      stage:
        caller === 'human.brain'
          ? 'brain'
          : caller === 'human.context_compaction'
            ? 'compaction'
            : caller === 'human.terminal_review'
              ? 'terminal_review'
              : 'auxiliary',
      model: modelLabel(input.model),
      durationMs,
      firstDeltaMs,
      retries,
      retryWaitMs,
      ok,
      inputTokens: usage?.inputTokens,
      outputTokens: usage?.outputTokens,
      cachedInputTokens: usage?.cachedInputTokens,
      reasoningTokens: reasoningTokens(usage)
    })
  }

  controlStarted(id: string, name: string): void {
    if (['load_skill', 'load_toolset', 'update_plan', 'ask_user_question'].includes(name)) {
      this.controls.set(id, Date.now())
    }
  }

  controlFinished(id: string, name: string, ok: boolean): void {
    const start = this.controls.get(id)
    if (start === undefined) return
    this.controls.delete(id)
    this.tool(name, ok ? 'completed' : 'failed', Date.now() - start)
  }

  tool(
    name: string,
    status: ToolLogStatus,
    durationMs: number,
    batch?: number,
    size?: number,
    callId?: string
  ): void {
    this.totals.tools++
    if (status === 'failed') this.totals.failedTools++
    this.totals.toolMs += durationMs
    this.write('tool', {
      name: resolveRuntimeToolName(name) ?? 'unknown',
      status,
      durationMs,
      batch,
      size,
      terminal: callId ? this.terminals.get(callId) : undefined
    })
    if (callId) this.terminals.delete(callId)
  }

  compaction(before: number, after: number, durationMs: number): void {
    this.totals.compactions++
    this.totals.compactionMs += durationMs
    this.write('compaction', { before, after, durationMs })
  }

  interaction(
    operation: 'poll' | 'write' | 'interrupt' | 'close',
    durationMs: number,
    inputChars: number,
    outputChars: number
  ) {
    this.write('terminal_interaction', { operation, durationMs, inputChars, outputChars })
  }
  terminalState(seq: number, count: number) {
    this.write('terminal_sessions', { seq, count })
  }
  approval(
    stage: 'policy' | 'ai' | 'human',
    durationMs: number,
    counts: Record<string, number | boolean>
  ) {
    this.write('terminal_approval', { stage, durationMs, ...counts })
  }
  private terminalCount = 0
  private readonly terminals = new Map<string, number>()

  terminal(callId: string, mode: 'pipe' | 'pty') {
    const terminal = ++this.terminalCount
    this.terminals.set(callId, terminal)
    const round = this.round
    const started = Date.now()
    let prepared = started
    let spawned: number | undefined
    let outputChars = 0
    let firstOutput: number | undefined
    let completed: number | undefined
    return {
      prepared: () => {
        prepared = Date.now()
      },
      spawned: () => {
        spawned = Date.now()
      },
      output: (chars = 0) => {
        outputChars += chars
        firstOutput ??= Date.now()
      },
      completed: () => {
        completed = Date.now()
      },
      released: (exitCode: number | null) => {
        if (spawned === undefined || completed === undefined) return
        this.write('terminal', {
          round,
          terminal,
          mode,
          operation: 'run',
          outputChars,
          durationMs: completed - started,
          firstOutputMs: firstOutput === undefined ? undefined : firstOutput - started,
          exitCode: exitCode ?? undefined,
          prepareMs: prepared - started,
          spawnMs: spawned - prepared,
          executeMs: completed - spawned,
          cleanupMs: Date.now() - completed
        })
      }
    }
  }
}
