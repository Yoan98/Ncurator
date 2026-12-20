import { currentAiLog } from '../../../../logging/AiPerformanceLog'
import { randomUUID } from 'node:crypto'
import { tool } from '@langchain/core/tools'
import type { IpcJsonObject } from '../../../../../../shared/types'
import type { TerminalToolContext } from '../../../types'
import { withToolLifecycle } from '../utils/lifecycle'
import { createToolEventEmitter } from '../utils/toolEvents'
import type { CapabilityActivityInput } from '../types'
import { isTerminalExcelMutationCommand } from './commandPolicy'
import {
  formatTerminalUnusableError,
  inspectTerminalOutputQuality,
  TERMINAL_UNUSABLE_OUTPUT_PLACEHOLDER
} from './terminalExec'
import { mapTerminalRunStatus } from './terminalToolStatus'
import type { TerminalCapabilityToolsInput, TerminalCapabilityToolsRuntimeState } from './types'
import { TerminalSessionLimitError, type TerminalCommandResult } from './TerminalSessionManager'
import type { TerminalRunOutput } from './outputTypes'
import { createTerminalRunToolSpec, TERMINAL_WRITE_STDIN_TOOL_SPEC } from './toolSpecs'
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
    session.fail(error, undefined, { toolName: session.toolName, ok: false, data })
    return data
  }
  session.succeed(undefined, { toolName: session.toolName, ok: true, data: payload })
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
    const data: import('../../../../../../shared/types').JsonObject =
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
    session.fail(message, undefined, { toolName: session.toolName, ok: false, data })
    return data
  }
  const launch = createTerminalRunToolSpec(ctx.platform)
  const terminalRun = tool(
    async (args) =>
      withToolLifecycle({
        emitter,
        toolName: launch.name,
        args: args as IpcJsonObject,
        execute: async (session) => {
          ctx.checkCancelled()
          const { command, description, tty = false, maxWaitSeconds } = args
          if (isTerminalExcelMutationCommand(command))
            return fail(session, '禁止使用终端命令创建或修改 Excel 文件。请使用 excel_edit。')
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
            runtime = await ctx.openCommandRuntime?.()
            timing?.prepared()
            const result = await sessionManager.run({
              ...scope,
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
      }),
    { name: launch.name, description: launch.promptSpec.description, schema: launch.inputSchema }
  )

  const stdin = TERMINAL_WRITE_STDIN_TOOL_SPEC
  const writeStdin = tool(
    async (args) =>
      withToolLifecycle({
        emitter,
        toolName: stdin.name,
        args: args as IpcJsonObject,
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
      }),
    { name: stdin.name, description: stdin.promptSpec.description, schema: stdin.inputSchema }
  )
  return { tools: [terminalRun, writeStdin], state }
}
