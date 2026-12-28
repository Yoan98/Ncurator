import { bindTool } from '../utils/bindTool'
import { currentAiLog } from '../../../../logging/AiPerformanceLog'
import { randomUUID } from 'node:crypto'
import type { JsonObject } from '../../../../../../shared/types'
import type { TerminalToolContext } from '../../../types'
import { withToolLifecycle } from '../utils/lifecycle'
import { createToolEventEmitter } from '../utils/toolEvents'
import type { CapabilityActivityInput } from '../types'
import {
  formatTerminalUnusableError,
  inspectTerminalOutputQuality,
  TERMINAL_UNUSABLE_OUTPUT_PLACEHOLDER
} from './terminalExec'
import { mapTerminalRunStatus } from './terminalToolStatus'
import type { TerminalCapabilityToolsInput, TerminalCapabilityToolsRuntimeState } from './types'
import { TerminalSessionLimitError, type TerminalCommandResult } from './TerminalSessionManager'
import type { TerminalRunOutput } from './outputTypes'
import { resolveTerminalWorkdir } from './workingDirectory'
import type { ToolLifecycleSession } from '../utils/lifecycle'
import { isCancelledError } from '../../../utils/runFailure'

type Step = {
  ctx: TerminalToolContext
  runId: string
  taskId: string
  stepId: string
  stepIndex: number
  command: string
  cwd: string
  emitActivity: (activity: CapabilityActivityInput) => void
}
const emitTerminalStepStarted = (input: {
  ctx: TerminalToolContext
  runId: string
  taskId: string
  stepId: string
  stepIndex: number
  command: string
  cwd: string
}): void => {
  input.ctx.sendEvent({
    type: 'terminal_step_started',
    runId: input.runId,
    taskId: input.taskId,
    stepId: input.stepId,
    stepIndex: input.stepIndex,
    command: input.command,
    cwd: input.cwd,
    createdAt: Date.now()
  })
}

const emitTerminalStepCompleted = (
  input: Step,
  exitCode: number,
  executionStatus: 'completed' | 'cancelled'
): void => {
  input.ctx.sendEvent({
    type: 'terminal_step_result',
    runId: input.runId,
    taskId: input.taskId,
    stepId: input.stepId,
    stepIndex: input.stepIndex,
    command: input.command,
    cwd: input.cwd,
    executionStatus,
    exitCode,
    timedOut: false,
    completedAt: Date.now()
  })
  input.emitActivity({
    actionType: 'terminal_exec',
    status: 'completed',
    summary:
      executionStatus === 'cancelled'
        ? `${input.command} -> cancelled`
        : `${input.command} -> exit ${String(exitCode)}`
  })
}

const emitTerminalStepFailed = (input: Step, error: string): void => {
  input.ctx.sendEvent({
    type: 'terminal_step_error',
    runId: input.runId,
    taskId: input.taskId,
    stepId: input.stepId,
    stepIndex: input.stepIndex,
    command: input.command,
    cwd: input.cwd,
    error,
    completedAt: Date.now()
  })
  input.emitActivity({ actionType: 'terminal_exec', status: 'failed', summary: error })
}

const finish = (session: ToolLifecycleSession, result: TerminalCommandResult) => {
  const payload: TerminalRunOutput = {
    terminalId: result.terminalId,
    status: mapTerminalRunStatus(result.returnReason, result.exitCode),
    exitCode: result.exitCode,
    output: result.output,
    readEndPosition: result.readEndPosition,
    hasMoreOutput: result.hasMoreOutput,
    skippedChars: result.skippedChars
  }
  const report = inspectTerminalOutputQuality(payload.output, '')
  if (report.unusable) {
    const error = formatTerminalUnusableError({ report, output: payload.output })
    const data = { ...payload, output: TERMINAL_UNUSABLE_OUTPUT_PLACEHOLDER, error }
    session.fail(error, { toolName: session.toolName, ok: false, data })
    return data
  }
  session.succeed({ toolName: session.toolName, ok: true, data: payload })
  return payload
}

export const buildTerminalCapabilityTools = (input: TerminalCapabilityToolsInput) => {
  const { ctx, runId, taskId, sessionManager, workspaceId, partnerId: chatSessionId } = input
  const state: TerminalCapabilityToolsRuntimeState = { stepIndex: 0 }
  const emitter = createToolEventEmitter({ ctx, runId, taskId })
  const scope = {
    chatSessionId,
    workspaceId,
    checkCancelled: ctx.checkCancelled,
    hasPendingUserMessages: ctx.hasPendingUserMessages
  }
  const fail = (session: ToolLifecycleSession, error: unknown) => {
    if (isCancelledError(error)) throw error
    const message = error instanceof Error ? error.message : String(error)
    const data: JsonObject =
      error instanceof TerminalSessionLimitError
        ? {
            error: message,
            scope: error.scope,
            limit: error.limit,
            sessions: sessionManager
              .list({ ...scope, activeRunId: error.scope === 'run' ? runId : undefined })
              .map((s) => ({
                terminalId: s.terminalId,
                status: s.status,
                command: s.currentCommand,
                ...(s.status === 'exited'
                  ? {}
                  : { runningSeconds: Math.floor((Date.now() - s.startedAt) / 1000) })
              }))
          }
        : { error: message }
    session.fail(message, { toolName: session.toolName, ok: false, data })
    return data
  }
  const terminalRun = bindTool('terminal_run', {
    ctx: ctx.runContext ?? { platform: ctx.platform, isSubagent: false },
    execute: async (args, toolName) =>
      withToolLifecycle({
        emitter,
        toolName,
        args,
        execute: async (session) => {
          ctx.checkCancelled()
          const { command, description, tty = false, maxWaitSeconds } = args
          const cwd = resolveTerminalWorkdir(args.workdir, input.defaultDirectory)
          const step = {
            ctx,
            runId,
            taskId,
            stepId: randomUUID(),
            stepIndex: ++state.stepIndex,
            command,
            cwd,
            emitActivity: input.emitActivity
          }
          emitTerminalStepStarted(step)
          input.emitActivity({
            actionType: 'terminal_exec',
            status: 'started',
            summary: '执行命令: ' + command
          })
          let runtime
          try {
            const timing = currentAiLog()?.terminal(session.toolCallId, tty ? 'pty' : 'pipe')
            runtime = await ctx.openCommandRuntime?.(cwd, session.toolCallId)
            timing?.prepared()
            const result = await sessionManager.run({
              ...scope,
              toolCallId: session.toolCallId,
              tty,
              timing,
              runtime,
              authority: ctx.runContext,
              ownerPartnerId: ctx.ownerPartnerId,
              observe: ctx.observeTerminal?.(session.toolCallId),
              onExit: (code, cancelled) =>
                emitTerminalStepCompleted(step, code, cancelled ? 'cancelled' : 'completed'),
              workspaceRootPath: cwd,
              environment: {
                ...runtime?.environment,
                ...ctx.humanRuntimeOverrides?.terminalEnvironment
              },
              platform: ctx.platform,
              runId,
              command,
              description,
              maxWaitSeconds
            })
            runtime = undefined
            if (result.returnReason === 'command_still_running')
              ctx.sendEvent({
                type: 'terminal_command_yielded',
                runId,
                taskId,
                terminalId: result.terminalId,
                currentTerminalPath: result.currentTerminalPath,
                readEndPosition: result.readEndPosition,
                createdAt: Date.now()
              })
            return finish(session, result)
          } catch (error) {
            runtime?.close()
            if (!isCancelledError(error))
              emitTerminalStepFailed(step, error instanceof Error ? error.message : String(error))
            return fail(session, error)
          }
        }
      })
  })

  const writeStdin = bindTool('terminal_write_stdin', {
    execute: async (args, toolName) =>
      withToolLifecycle({
        emitter,
        toolName,
        args,
        execute: async (session) => {
          const start = Date.now()
          try {
            const result = await sessionManager.read({
              ...scope,
              ...args,
              context: ctx.runContext,
              toolCallId: session.toolCallId
            })
            currentAiLog()?.interaction(
              args.action ?? (args.chars ? 'write' : 'poll'),
              Date.now() - start,
              args.chars?.length ?? 0,
              result.output.length
            )
            return finish(session, result)
          } catch (error) {
            return fail(session, error)
          }
        }
      })
  })
  return { tools: [terminalRun, writeStdin], state }
}
